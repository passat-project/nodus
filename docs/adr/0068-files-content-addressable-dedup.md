# ADR-0068. Контентная дедупликация файлов в SILO (CAS на базе SHA-256 и `FileBlob`)

- **Статус:** Принят
- **Дата:** 2026-12-14
- **Контекст:** issue #1504 (эпики #476, #682 — миграция ~430 ГБ файлов из Bitrix24), дополняет [ADR-0013](0013-files-storage-phase1.md), согласуется с [ADR-0014](0014-office-viewer-onlyoffice.md), [ADR-0028](0028-files-scanning-and-archive-unpacking.md), [ADR-0050](0050-assistant-attachment-text.md) и будущим CDE-контуром (`docs/product/incubator/i-004-cde.md`)

## Контекст

В проектной строительной компании (~170 сотрудников) одни и те же тяжёлые файлы — чертежи DWG/PDF (сотни МБ), видеорендеры, архивы проектной документации, сканы и презентации — многократно пересылаются в личные и групповые чаты, прикрепляются к задачам, проектам, письмам и статьям Базы знаний, а при миграции из Bitrix24 (`#682`, ~300–400 ГБ истории) встречаются десятки точных дублей под разными `bitrixId` и именами с суффиксом `(1)`.

В фазе 1 ([ADR-0013](0013-files-storage-phase1.md)) каждый upload писал отдельный объект `files/<fileId>` в SILO (`FileObject.key` имел `@unique`), что приводило к кратному росту диска при повторной загрузке идентичных байтов. При этом:

1. **Имя файла не влияет на SHA-256 содержимого.** Переименование файла в ОС, копирование или битриксовский суффикс `(1)` оставляют байты неизменными. (В частном опыте с семействами Revit `.rfa` хэш менялся не от переименования в ОС, а при пересохранении *внутри Revit*, который переписывает внутренние OLE2-потоки `BasicFileInfo`/timestamp.)
2. **Клиентская дедупликация опасна.** Схемы «клиент шлёт хэш → сервер отвечает „файл уже есть“» создают side-channel оракул (Harnik–Pinkas–Shulman), позволяющий определить наличие конфиденциального документа у коллег.
3. **Готовность к CDE (`И-004`) и миграции (`#682`).** Будущее хранение проектной документации по папкам предполагает, что один физический документ может быть подключён к нескольким проектам как независимые логические карточки со своими правами, версиями и статусами выдачи.

## Решение

### 1. Трёхуровневая модель данных (`FileBlob`)
- Вводится таблица `file_blobs` (`id UUID PK`, `bucket`, `sha256`, `storage_key @unique`, `size BIGINT`, `state: 'active' | 'deleting'`, `orphaned_at`, `created_at`, `updated_at`) с частичным уникальным индексом `CREATE UNIQUE INDEX "file_blobs_active_bucket_sha256_key" ON "file_blobs"("bucket", "sha256") WHERE "state" = 'active'` и `CHECK ("size" >= 0 AND "sha256" ~ '^[0-9a-f]{64}$' AND "state" IN ('active', 'deleting'))`.
- С `file_objects.key` снят `@unique` (заменён B-tree индексом); в `file_objects`, `file_versions`, `file_derivatives` добавлена nullable-ссылка `blob_id UUID REFERENCES file_blobs(id) ON DELETE RESTRICT` с B-tree индексами; в `file_derivatives` добавлено поле `source_sha256` с индексом `(source_sha256, kind, status)`.
- Все внешние модули продолжают обращаться к файлам через порт `FILE_STORAGE` по plain UUID `fileId` (I3/I8). Существующие legacy-строки (`blob_id IS NULL`) сохраняют полную обратную совместимость (expand-only).

### 2. Поколенческие ключи в SILO
- Физические CAS-объекты хранятся по ключу `files/blobs/<aa>/<bb>/<sha256>-<blobId>`, временные потоковые загрузки — в `files/staging/<uploadId>`, с нейтральным `Content-Type: application/octet-stream` (клиентский MIME хранится в `file_objects.mime` и отдаётся `FilesController`).
- Уникальный `<blobId>` в ключе исключает гонку реанимации: физическое удаление старого поколения блоба (`state = 'deleting'`) никогда не пересечётся с новой загрузкой того же `sha256`.
- Префикс `files/` покрывается действующей политикой `minio-init` и сверкой сирот `StorageS3OrphansService` (`findKnownS3Keys` включает `file_blobs.storage_key`).

### 3. Строго серверная двухуровневая загрузка (`ContentBlobService`)
- Клиентских эндпоинтов проверки хэша нет; `sha256` и `blobId` никогда не возвращаются в пользовательских DTO и `ETag` (`"${id}-v${v}"`).
- **Inline (`size <= 4 MiB` при глобальном лимите процесса `inFlightInlineBytes <= 64 MiB`, освобождение в `finally`):** однопроходное чтение с потолком `size + 1`, дренажем `content.resume()` при переполнении и проверкой `EMPTY_CONTENT_SHA256`. При наличии `active`-блоба — привязка в одной транзакции без обращений к SILO (`0` S3 IO); иначе 1 прямой `putObject` → транзакция `INSERT ... ON CONFLICT (bucket, sha256) WHERE state = 'active' DO NOTHING` + `createWithVersion` с компенсационным удалением проигравшего/непривязанного ключа.
- **Staging (`size > 4 MiB` или при исчерпании inline-бюджета):** потоковая запись `MinioStorageDriver.putWithHash` (`partSize = 5 MiB` для снижения пиковой буферизации SDK в 12.8×) в `files/staging/<uploadId>` с одновременным SHA-256 без буферизации в RAM. После EOF в `try/finally` (гарантированное удаление staging): при дубле — привязка без `CopyObject`; иначе серверный `CopyObject` → транзакция `ON CONFLICT DO NOTHING` + `createWithVersion` с компенсацией.

### 4. Copy-on-Write в ONLYOFFICE, PDF-производные и OCR
- **ONLYOFFICE (`OfficeCallbackService`):** правка общего документа создаёт новый `FileBlob` и новую `FileVersion` для редактируемого `FileObject`; исходный `FileBlob` неизменяем и остаётся у остальных владельцев. Применяется паттерн `stageBufferForCommit` + транзакция в строгом порядке блокировок **`file_objects FOR UPDATE → file_blobs FOR UPDATE`** (с повтором при `BlobVanishedRetryError` и безопасной компенсацией только собственного `uploadedCandidateKey`).
- **PDF-производные (`DerivativesService`):** в Gotenberg передаётся обезличенное имя (`document.<ext>`), исключающее попадание чужих имён файлов в поля `FILENAME`. Донорство готового PDF по `source_sha256` выполняется строго в пределах того же владельца (`fo.owner_id = ownerId`) под замком `file_objects FOR UPDATE → file_derivatives.status !== 'ready' → isTextDenied(..., tx) → file_blobs (state = 'active') FOR UPDATE` — это закрывает межпользовательский оракул `/CreationDate` и утечку из секретных проектов/личных чатов; конфиденциальные файлы (`isTextDenied === true`) пишут `source_sha256 = null` и никогда не становятся донорами (ADR-0050).
- **OCR (`FileOcrService`):** для `pdf`/`docx` с `blobId !== null` проверяется до 5 кандидатов `findReadyDuplicatesBySha256(blobSha256, file.id, kind)` до скачивания файла из SILO, с обязательной проверкой `isTextDenied(candidate.fileId)` для каждого донора (ADR-0050).

### 5. Безопасное удаление без `ref_count` и ночная дочистка
- Вместо хрупкого денормализованного `ref_count` используется liveness-derived проверка под `FOR UPDATE` в едином порядке **`file_objects (ORDER BY id) → file_blobs (ORDER BY id)`**: после удаления строк `file_objects`/`file_versions`/`file_derivatives` вызывается `markOrphanedBlobsDeletingInTx` (`NOT EXISTS` по 3 таблицам → `state = 'deleting', orphaned_at = NOW()`).
- После `COMMIT`: сброс `metaCache` (с монотонной эпохой `metaCacheEpoch` против `inFlight`-гонки чтения) и fail-soft `finalizeDeletingBlobs` (`driver.remove` с проверкой массива частичных ошибок S3 `DeleteObjects` → `DELETE FROM file_blobs WHERE id = ANY($removedIds) AND state = 'deleting'`).
- Ночной `FilesTrashPurgeSweeper` страховочно дочищает зависшие `deleting`-блобы (> 5 мин, с `skipIds` против head-of-line) и брошенные `files/staging/*` (> 2 ч, с верхним лимитом объектов/пачек за прогон).

### 6. Честная аналитика экрана «Хранилище» без оракула
- `GET /api/v1/admin/storage/overview` считает физический объём SILO (`active` блобы + уникальные legacy-ключи), live-логический объём по `file_objects`/`file_versions`/`file_derivatives`, экономию (`savedBytes`, `savedPercent`), `uniqueBlobsCount` и `reclaimableTrashBytes`.
- Для администратора без права `correspondence.view_confidential` все срезы (`overview` включая `topSavedFiles`, сгруппированные `files`/`trash`, `files/:id/usages`, `cleanup/summary`, а также отчётные `freedBytes` в `trash/purge`, `trash/empty`, `cleanup/prune-versions`, `cleanup/unclaimed-and-exports`) рассчитываются строго по неконфиденциальному срезу (0 оракула конфиденциальных писем; фактическое удаление в SILO при этом всегда защищает конфиденциальные ссылки).

## Последствия

- **Плюсы:** физическая экономия диска при пересылках и миграции Bitrix24 (`#682`), нулевое влияние на UX и права (I8), отсутствие гонок «удаление vs загрузка», мгновенное освобождение места после удаления последней копии, готовый SHA-256 фундамент для CDE (`И-004`) и антивирусного сканирования (`#458`).
- **Ограничения:** только точная побайтовая дедупликация (пересохранённые с новыми метаданными файлы считаются отдельными блобами); до 64 МиБ RAM процесса API может временно использоваться под inline-буферы мелких загрузок; при откате кода на старую версию чтение файлов продолжит работать (`key` валиден), но массовую очистку корзины на старом коде запускать нельзя.
