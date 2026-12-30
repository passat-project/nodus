# Модуль files (M9: #57 — ADR-0013, #138 — ADR-0014)

Объектное S3-хранилище **SILO** (поддерживаемый форк MinIO от Pigsty,
`silo.pigsty.io`, образ `pgsty/silo`; upstream MinIO архивирован — ADR-0013)

- **движок просмотра офисных вложений ONLYOFFICE** (#138).

* метаданные `file_objects`/`file_versions` (версии: правки ONLYOFFICE
  растят номер, указатель `file_objects.key` — текущая). Первый потребитель
  — chat (вложения сообщений); дальше — correspondence (вложения писем),
  стикеры, аватарки.

## Границы (I3/I13)

- Наружу — порты **`FILE_STORAGE`** (`core/ports/file-storage.port.ts`:
  `save(meta, stream) → {fileId}`, `remove(fileIds)` и `clone(fileIds, ownerId) → Map<oldId, newId>`
  — батчевое CAS-клонирование с legacy-фолбэком для изоляции доменов приватности при пересылке, #2006) и **`AVATAR_PROCESSOR`**
  (`core/ports/avatar-processor.port.ts`, #186: валидация PNG/JPEG/WebP ≤10 МБ
  по magic bytes с пиксельным потолком декодирования 4096² (#231, канон #221 —
  декомпрессионные бомбы) → квадратный WebP-дериват ≤640, реализация `avatars/`).
  Потолок разрешения отдаётся отдельным кодом `FILE_AVATAR_TOO_LARGE_RESOLUTION`
  (details `pixelLimit`, #725): файл не битый, у фото слишком много пикселей —
  интерфейс показывает причину, а клиент (`shared/chat/avatar-compress.ts`)
  даунскейлит фото с телефона до 2048 px до отправки. Оригинал сохраняется
  ПОСЛЕ успешного декода (отказ не оставляет сироту в бакете) и без метаданных:
  EXIF/GPS срезается перекодировкой в свой формат с запечённой ориентацией
  (файлы ≤512 КБ клиент по правилу владельца не пережимает — они приходят с
  EXIF), файл без метаданных хранится байт-в-байт (security-ревью 12.11),
  и **`DOCUMENT_CONVERTER`** (`core/ports/document-converter.port.ts`,
  «Основной документ письма» #56: HTML+ассеты → PDF; реализация
  `derivatives/gotenberg-converter.provider.ts` — Chromium-роут того же
  Gotenberg, A4 с полями; производные #139 остаются на LibreOffice-роуте).
  Модуль `@Global` (как CryptoModule): потребитель инжектит токен без
  межмодульного импорта.
- Обратное направление — реестр **`FileAccessRegistry`**
  (`core/ports/file-access.registry.ts`, #138/#55): право пользователя на файл
  в контексте потребителя. Контрибьютор объявляет `static readonly
fileAccessContext` (`chat`, `letter`), DiscoveryService находит его среди
  провайдеров (multi-токен `FILE_ACCESS_CONTRIBUTORS` упразднён в #55 — второй
  потребитель не требовал правки каждого модуля). files OR-ит решения с
  владением файла (`owner_id`); чужим — 404. Явный `deny` контекста — вето
  поверх владения (AUD-004, #866: исключённый из беседы автор теряет доступ
  к приложенным файлам; незаклеймленная загрузка остаётся у владельца);
  deny снимает только владение, положительное решение другого контекста
  сохраняется (решающий задачи читает вложение беседы задачи, не состоя
  в ней, #433). Файлы писем:
  `LetterFileAccess` (видимость письма, `canEdit:false` — входящий документ
  неизменяем).
- Метаданные файлов для чужих DTO — порт **`FILE_OBJECT_READER`**
  (`core/ports/file-object-reader.port.ts`, #55): имя/mime/размер пачкой;
  содержимое — по подписи `SignedUrlService` после проверки видимости.
- Выжимки (`excerpts`) и полные готовые страницы (`readyPages` для чанкинга `search_chunks`, #1251) извлечённого и распознанного (OCR) текста — порт
  **`FILE_TEXT_READER`** (`core/ports/file-text-reader.port.ts`, #1246, #1250, #1251) для
  `LetterSearchSourceProvider`, `MessageSearchSourceProvider`, `KbSearchSourceProvider` и `SearchEmbedService`; очистка кэша текста при смене конфиденциальности — порт **`FILE_TEXT_PURGER`** (#1250).
- **Локальный OCR и постраничный текст (#1246, #1250, профиль `ai-ocr`, I11/I13):**
  - Порт **`OCR_PROVIDER`** (`core/ocr/`, `HttpRapidOcrProvider` поверх
    `infra/ocr/` на RapidOCR PP-OCRv5 ONNX + `NoopOcrProvider` при
    `OCR_ENABLED=false`; поддерживает передачу файлов с диска через `openAsBlob(filePath)`
    без нагрузки на RAM V8, лёгкие эндпоинты `POST /v1/ocr/pdf-info` и `POST /v1/ocr/pdf-text`
    на базе `pypdfium2` вне `ocr_semaphore` и различает терминальные ошибки формата
    `400`/`413`/`422` без пустых ретраев BullMQ, #1899).
  - Таблица `file_text_pages` (раскрытый FTS GIN `file_text_pages_tsv_expr_idx` +
    триграммный GIN `file_text_pages_text_trgm_idx` по `ocr_status = 'ready'`) и
    расширение `file_text_extracts` (`ocr_status`, `content_sha256`, `ocr_error`).
  - Очередь BullMQ **`file-ocr`** с гибкими приоритетами (`OCR_PRIORITY_LETTER=1`,
    `OCR_PRIORITY_DOCUMENT=5`, `OCR_PRIORITY_CHAT_DOC=8`, `OCR_PRIORITY_TAIL=10`,
    `OCR_PRIORITY_CHAT_IMAGE=20`, быстрый флаг `OCR_CHAT_ENABLED=true`), потолком
    файла `OCR_MAX_FILE_BYTES=500 МБ` (`524288000`) и потоковым порогом
    `OCR_STREAM_THRESHOLD_BYTES=50 МБ` (крупные PDF > 50 МБ спулятся из SILO во
    временный файл с параллельным SHA-256 и разбираются через `/v1/ocr/pdf-text` +
    `openAsBlob` с гарантированной очисткой в `finally`, `file-ocr-stream.helpers.ts`, #1899),
    Fast-Track стр. 1–2, чанкованием хвоста, умным PDF triage (`file-text.triage.ts`,
    `file-ocr-pdf-triage.ts` с фолбэком на `/v1/ocr/pdf-info`), весовым семафором
    `WeightedWorkerSemaphore` с анти-голоданием, `backgroundTimeoutMs = 90_000` и
    zero-copy передачей буфера (`transferList`) в `file-text.worker.ts`, двухступенчатым
    фильтром картинок чатов (`file-ocr-chat-filter.ts`), нормализацией OCR-текста
    (`file-text.normalize.ts`), дедупликацией по SHA-256 и проверкой приватности
    `FileAccessRegistry.isTextDenied` до и после OCR (ADR-0050).
  - Автономный фоновый добор хвостов OCR (`FileOcrAutonomySweeper` + `FileOcrAutonomyRepository`,
    #1899, #1941): раз в 15 мин (первый запуск через 2 мин; отключается `OCR_AUTO_BACKFILL_ENABLED=false`)
    при общей глубине очереди `< 200` добирает до 100 неконфиденциальных файлов без готового
    `file_text_extracts` или зависших в `pending`/`partial` > 30 мин строго по таблицам `files` (I3);
    при длинном хвосте картинок чата (`>= 200` и `< 150 000`) проверяет полосу приоритетов `letter`/`document`/`tail`
    через `Queue.getCountsPerPriority` и продолжает добирать рабочие документы (`letter`, `kb`, `task`, `project`)
    поверх хвоста чатов без голодания хвостовых чанков PDF. Воркер `FileOcrWorker` при временной недоступности `nodus_ocr` (`ECONNREFUSED`/`HTTP 503`)
    ставит локальную паузу с backoff `5 → 30 с` и переносит задачу в `delayed` через `DelayedError` без сжигания `attemptsMade`.
  - Новые маршруты: `GET /api/v1/files/:id/text/search` и `GET /api/v1/files/:id/text/pages`
    (для инструментов ИИ-агента `files.search_in_file` и `files.read_pages`), а также
    авторизованный `GET /api/v1/files/:id/view` (`FileViewResponse`, #1833) для открытия
    файла из вкладки «Файлы» единого поиска (проверка прав через `OfficeSessionService.resolveAccess`,
    `410 FILE_QUARANTINED` на заражённые, `Cache-Control: no-store`, короткий 30-мин TTL с
    привязкой к версии `?v=N` по SEC-07 и `pdfUrl` при готовом PDF-деривате).
  - **Поисковая проекция файлов (`search/file-search-source.provider.ts`, #1833):**
    `FileSearchSourceProvider` (`source_type = 'file'`, `aclKind = 'file'`) индексирует живые
    незаражённые корневые объекты `file_objects` (без системных `avatars/`/`stickers/`/`exports/`/`link-previews/`),
    разбирает имя файла на токены и расширение (`buildFileNameKeywords`), подмешивает выдержку
    текста для неконфиденциальных файлов (fail-closed через `FileAccessRegistry.filterTextDenied`, ADR-0050)
    и сканирует таблицу линейно по PK `id`. Видимость файлов в поиске режется строго через
    таблицу связей `search_document_files` и права на родительские сущности.
  - CLI-бэкфилл существующих вложений писем, БЗ и чатов: `pnpm --filter @nodus/api ocr:backfill -- --dry-run [--include-chat] [--include-kb] [--include-failed] [--after-id=<uuid>]`.
- **Производные писем:** обработчик `correspondence.letter_received`
  (`events/letter-received.handler.ts`) ставит офисные вложения в очередь
  PDF-копий — тяжёлая работа вне HTTP-запроса.
- `file_objects`/`file_versions` — только через `FilesRepository`.
- **Админ-модуль «Хранилище» (`admin/`, #1238, #1609, #1709):** 17 маршрутов `/api/v1/admin/storage/*` под `portal.settings.manage` (без фичефлага, ядро). Проекция `file_usage_index` строится через `StorageUsageRegistry` (`core/ports/storage-usage.registry.ts`, 7 контрибьюторов: `chat`, `correspondence`, `kb`, `tasks`, `reports`, `directory`, `views`) с массивом раздельных доменов `privacy_domains` (`letter_confidential`, `secret_project`, `private_task`, `personal_report`, `restricted_kb`). Актуализация проекции выполняется фоновой очередью BullMQ `StorageMaintenanceQueue` (keyset-пагинация, батчевый `unnest`-upsert, heartbeat-лок, периодическая сверка раз в 6 ч) и подписчиком `StoragePrivacyIndexHandler`. Единая 30-дневная корзина (`FilesTrashRepository`, `FilesTrashPurgeJob`/`Sweeper`), сжатие версий ONLYOFFICE (`FilesVersionsPruneRepository`), 2-шаговая сверка сирот бакета SILO (`StorageS3OrphansService` с лимитом кэша и heartbeat-локом), метрики диска/S.M.A.R.T. физических накопителей из read-only JSON (`STORAGE_DISKS_HEALTH_PATH`, сборщик хоста `scripts/prod-disks-health.mjs`)/PostgreSQL/бэкапа (`StorageSystemMetricsService`, строго fail-soft без привилегий и `/dev/*`). Официальные письма защищены (`409 STORAGE_FILE_PROTECTED`), живые привязки защищены атомарной проверкой `beforeMutate` под `FOR UPDATE` с разворотом `derivedFrom`, домены приватности фильтруются строго fail-closed, ссылки контента в админ-API отсутствуют.

## Механика

- **Загрузка** (потребитель вызывает порт `FILE_STORAGE`): стрим → `ContentBlobService`
  (см. раздел «Контентная дедупликация CAS» ниже; физические ключи
  `files/blobs/<aa>/<bb>/<sha256>-<blobId>`, временные `files/staging/<uploadId>`;
  legacy-ключи `files/{fileId}` поддерживаются на чтение и удаление для обратной совместимости).
  Счётчик байт сверяется с заявленным `size` — расхождение = `FILE_SIZE_MISMATCH`,
  объект удаляется. Затем `file_objects` + `file_versions` (v1) в БД. Потолок хранилища — 200 МБ
  (`STORAGE_MAX_FILE_BYTES` + лимит busboy в main.ts).
  **Порог multipart `partSize = 5 МиБ`** (`SILO_MULTIPART_PART_SIZE`, #713, #1504): клиент хранилища
  до 5 МиБ буферизует файл и делает один PUT, свыше 5 МиБ — multipart-загрузку частями по 5 МиБ
  (её список и части требуют `s3:ListBucketMultipartUploads`/`s3:ListMultipartUploadParts` в политике
  учётки). При сбое `put` отменяет незавершённую загрузку
  (`removeIncompleteUpload`) — иначе брошенные части не убирает никто.
- **Отдача**: `GET /api/v1/files/:id/content?exp&sig[&v=N]` — `@Public`,
  HMAC-подпись (`SignedUrlService`, `STORAGE_URL_SECRET`, TTL 24 ч с 1-часовым бакетом
  по умолчанию, 5-мин бакет для коротких документных ссылок SEC-07 и явный opt-in 24-часовой
  бакет `IMMUTABLE_MEDIA_BUCKET_SECONDS` строго для неизменяемых аватарок, стикеров и миниатюр
  с зажимом `<= ttl`, #1431; константное сравнение); ресурс подписи включает версию (`{id}:v{N}`) и
  флаг нормализации `office=1` (`{id}:office`), поэтому к обычной ссылке
  флаг не добавить (#1007) — ссылкой на v2 не открыть v3. URL выпускает
  потребитель в DTO (`fileContentUrl` / `fileVersionUrl`). `FilesRepository.findById`
  держит 60-секундный LRU-кэш метаданных (макс. 2 000, только для `clean` или серверных
  дериватов `derivedFrom !== null` и не `infected`, со сбросом в `saveVersion`/`deleteMany`, #1431);
  обработка изображений (`AvatarService`, `ThumbnailService`) идёт через FIFO-семафор
  `runWithSharpSlot` (`core/media/sharp-limiter.ts`, 2 слота, `sharp.concurrency(2)`). Нормализация
  читает не больше 5 МиБ (независимо от `size` в БД) и не больше четырёх
  параллельно на процесс — сверх лимита 429 `RATE_LIMITED`. ETag `{id}-v{N}` → 304 (только для
  запросов без `Range`; для `GET /files/:id/derivative/:kind` также проверяется `If-None-Match` → 304
  после всех проверок подписи и карантина); Content-Disposition inline (изображения и
  видео-контейнеры) / attachment; `scan_status=infected` → 410
  `FILE_QUARANTINED` (сканер — фаза 2/M14, до него pending отдаётся).
  **Range/206 (#1005)**: браузер запрашивает байтовые диапазоны — срез
  читается из хранилища (`getPartialObject`, без буферизации), ответ 206 +
  `Content-Range` + `Accept-Ranges: bytes`; без этого Chrome/WebKit считают
  поток не-seekable до полной загрузки (Safari не воспроизводит) и
  перемотка видео недоступна. `If-Range` не даёт склеить срезы разных
  версий; диапазон вне файла — 416 `FILE_RANGE_NOT_SATISFIABLE`
  (`Content-Range` с полным размером); негодный/многодиапазонный `Range`
  игнорируется (200 целиком). Порядок — «собрать заголовки → открыть поток →
  выставить заголовки на ответ»: сбой хранилища уходит чистым конвертом ошибки
  без медиа-заголовков, а бросок на сборке заголовков не оставляет поток
  открытым. Ответ несёт
  `Content-Security-Policy: default-src 'none'; sandbox`
  (defense-in-depth для пользовательского контента, security-ревью #1005);
  `Content-Type` санитизируется (`safeContentType`: управляющие символы,
  не-формат или длиннее 128 символов → `application/octet-stream`), имя —
  `safeFileName` (≤200 символов, обрезка по код-пойнтам без разрыва эмодзи,
  пустое имя → «файл»; вырезаются управляющие символы, одиночные суррогаты и
  невидимые bidi-переопределения — подмена расширения, CWE-451; применяется
  при сохранении, чтении legacy-строк и в `Content-Disposition` обеих веток),
  иначе заголовок роняет или раздувает ответ до нечитаемого клиентами. HEAD
  отдаёт заголовки без тела и без
  открытия потока (`reply.hijack`; глобальные хуки обязаны ставить заголовки
  через `reply.header()`, `raw.setHeader` в HEAD не попадёт). На производной
  (`derivative`, PDF) `Content-Type` — константа `application/pdf` (не mime
  из БД), CSP-песочницы НЕТ: pdf.js забирает её как подресурс (CSP не
  применяется), а прямой навигации `sandbox` может отключить встроенный
  просмотрщик Chrome — `nosniff` + `application/pdf` достаточно.
- **Текст для ассистента (#922, ADR-0050)**: `GET /api/v1/files/:id/text` —
  обычная авторизация (не `@Public`, не HMAC), фичефлаг `assistant` (I10) и право
  `assistant.use` (I8): права через `OfficeSessionService.resolveAccess`
  (владение / участник беседы / видимое письмо), чужим — 404. **Конфиденциальное
  письмо — 403 `FILE_TEXT_FORBIDDEN` до кэша и парсинга** (граница эпика #889;
  `FileAccessDecision.textDenied`). PDF с текстовым слоем — `unpdf`, DOCX —
  `mammoth`; magic-байты сверяются с расширением (`FILE_TEXT_INVALID`). Разбор
  идёт в **`worker_threads`** (`file-text.worker.ts` + `file-text.runner.ts`), а
  не в event loop API: поток с `resourceLimits` (OOM документа не роняет процесс),
  таймаут 25 с и обрыв запроса клиентом (`AbortSignal` из `reply.raw close`)
  уничтожают поток (`terminate`) — крафтовый файл не останавливает портал.
  Потолки: 20 МБ (413), 100 страниц, 60 000 знаков; ZIP-бюджет DOCX (все шесть
  полей EOCD, ZIP64 и локатор в комментарии отвергаются, каждая запись
  фактически распаковывается — mammoth читает не только `word/document.xml`) и
  потоковое чтение текста PDF с постраничными потолками — защита от архивных
  бомб и всплесков памяти; 10 извлечений/мин и одно параллельное извлечение на
  сотрудника, 2 одновременных на процесс (429 `RATE_LIMITED`). При выключенном
  OCR (`OCR_ENABLED=false`) сканы не распознаются и помечаются (`scannedPages`);
  при включённом (`OCR_ENABLED=true`, #1246) PDF-сканы и растровые изображения
  распознаются локально (`nodus_ocr`), а результат хранится в `file_text_pages` и
  `file_text_extracts` (новая версия пересчитывает). Кэш —
  `file_text_extracts` по версии файла (новая версия пересчитывает), параллельные
  запросы дедуплицируются; последний ушедший клиент убивает общий разбор; при
  включении конфиденциальности или удалении письма строки кэша снимаются
  (события `correspondence.letter_updated`/`letter_deleted`), а при явном снятии
  конфиденциальности (`confidential: true → false`, #1275) поддерживаемые вложения
  автоматически возвращаются в очередь `file-ocr` (с fail-closed проверкой `isTextDenied`
  внутри `FileOcrService`). Ответ —
  `Cache-Control: no-store`; чтение пишется в `audit_logs` (`files.text_read`,
  без текста). Текст в логи/аудит/журнал прогона не пишется — только шапка
  файла в превью.
- **ONLYOFFICE (#138, #1709)**: контейнер `documentserver` (CE 10.0.0.1, compose-профиль
  `office`, ADR-0014, с `IP_FILTER_RULES`, `ALLOW_META_IP_ADDRESS=false` и `WELCOME_PAGE_ENABLED=false`). Сессия `GET /files/:id/office-session?mode=view|edit[&version=N][&theme=light|dark]`:
  право → конфиг `DocsAPI.DocEditor` целиком на сервере + JWT HS256 с обязательным `exp`
  (`OFFICE_JWT_SECRET`, опциональный `theme` маппится в `customization.uiTheme`:
  `theme-white` / `theme-night`, #1652); для активной edit-сессии используется единый
  `activeEditKey` в Redis (сбрасывается на `status 4` и финальном `status 2`, сохраняется при forcesave `status 6`). Callback `POST /files/:id/office-callback` (@Public,
  строгий Bearer JWT HS256 с верификацией `fileId` и чтением тела строго из `decoded.payload`): статусы 2/6 → скачивание собранного файла (origin →
  `OFFICE_INTERNAL_URL`; fail-closed против SSRF: невалидный/не-http(s) url
  колбэка — `VALIDATION_FAILED`, кривой `OFFICE_INTERNAL_URL` — 500, сырой
  url никогда не запрашивается) → новая FileVersion + указатель + событие
  `file.version_created` (outbox) + аудит `files.office_save` в одной
  транзакции. Скачивание устойчиво к заголовкам (#182): тело читается в буфер
  (потолок 128 МБ) и хранилище получает ТОЧНЫЙ фактический размер —
  отсутствующий/расходящийся content-length (gzip-декодирование, chunked) не
  валит сохранение (расхождение — warn); подпись md5 из url DS — внутренняя
  контрольная сумма их кэша (формат не документирован): расхождение — warn.
  Дедуп: `source_key` +
  `source_lastsave` (повторная доставка и forcesave→закрытие не плодят
  версии), а для параллельных ретраев без lastsave — детерминированная
  сверка снимка `expectedVersion` с `file.version + 1` под замком строки (#1451)
  плюс unique(fileObjectId,version) как страховка.
  Параллельные сохранения (AUD-015) сериализуются замком строки файла:
  `FOR UPDATE` — ПЕРВЫЙ шаг транзакции версии, по свежей строке считаются
  номер версии, устаревший ключ и дедуп (загрузка объекта остаётся вне
  транзакции). Copy-on-Write CAS (#1504): новый снимок сохраняется через
  `ContentBlobService.stageBufferForCommit` в поколенческий ключ
  `files/blobs/<aa>/<bb>/<sha256>-<blobId>` (или переиспользует существующий `active`-блоб),
  не затрагивая старый блоб других копий файла; два колбэка не перезаписывают один объект,
  а читатели берут `key` строки версии. Откат транзакции/дедуп удаляют неиспользованный
  собственный кандидат (компенсация);
  нарушение unique(fileObjectId,version) (P2002) трактуется как «уже
  сохранено» и подтверждается.
  **Отзыв доступа и деактивация (#356, #1709):** открытые `view` и `edit`-сессии регистрируются
  в Redis (`nodus:office:sessions:<userId>` / `nodus:office:documents:<key>` / `nodus:office:file-sessions:<fileId>`,
  TTL 7 суток); подписчик `OfficeUserDeactivatedHandler` (деактивация, отзыв сессий, сброс/смена пароля, смена логина,
  смена прав, исключение из чата/проекта/задачи/письма, удаление файла) шлёт Document Server
  команду `drop` (`operation: 'command'`, JWT в теле, `/command` с фолбэком на
  `/coauthoring/CommandService.ashx`) — лишённый доступа пользователь теряет сессию,
  остальные соавторы сессию не теряют. Сеть/5xx — событие повторяется диспетчером;
  постоянные ошибки (`5`/`6`) логируются и аудируются (`files.office_drop_failed`).
  Вторая линия — колбэк сохранения проверяет активность и актуальные права редакторов
  под замком строки (fail-closed `503` при недоступности Redis, без подстановки `ownerId`)
  и пишет аудит `files.office_save_rejected` при отказе.
  `GET /files/office-config` —
  публичные параметры движка (фолбэки реестра); `GET /files/:id/versions` —
  история с подписанными ссылками. Правка — при `OFFICE_EDIT_ENABLED`
  (умолчание включено, `${OFFICE_EDIT_ENABLED:-true}` в `docker-compose.yml`)
  И праве И редактируемом формате (таблица `contracts/files/office-formats`);
  правит **любой участник беседы** — правило продукта, решение владельца
  2026-11-16 (AUD-035).
- **Учётка**: `minio-init` (compose) создаёт бакет и сервисного пользователя
  `nodus-api` с политикой только на свой бакет (клиент форка — `mcli`,
  mc-совместимый): объекты + `HeadBucket`/`Location` + `ListBucket` и
  `ListBucketMultipartUploads`/`ListMultipartUploadParts` (последние три
  bucket-level, но узкие — ARN одного бакета; нужны клиенту для multipart-загрузок
  > 5 МиБ, #713, #1504); root-креды api не получает. Дрейф политики ловит страж
  > `scripts/lib/storage-policy.test.mjs` (шаг `pnpm test:scripts`).
- **Уборка**: брошенные загрузки (неотправленные >48 ч) снимает потребитель
  (chat — при следующей загрузке владельца); незавершённые multipart-загрузки
  отменяются при сбое `put` в том же процессе (обрыв стрима, отказ SDK);
  брошенные жёстким падением процесса (kill/OOM) снимает **периодическая
  уборка** `storage/stale-multipart.job.ts` (#715): repeatable-джоб BullMQ
  (`files-stale-uploads`, раз в `STORAGE_STALE_UPLOAD_INTERVAL_HOURS`,
  Job Scheduler API — upsert по стабильному id) перечисляет незавершённые
  загрузки бакета (`ListMultipartUploads` + `ListMultipartUploadParts` ради
  байт) и отменяет старше `STORAGE_STALE_UPLOAD_AGE_HOURS`
  (`AbortMultipartUpload` по uploadId); загрузку без даты инициации не трогает
  (возраст не доказан), лог-метрика прохода — `scanned/aborted/abortedBytes/
skippedFresh/skippedUnknownAge/failed` (`storage/stale-multipart.sweeper.ts`).
  ILM-правил на незавершённые загрузки в SILO нет; объект-сирота при сбое БД
  после put — редок, уборка фазы 2.

## Env (`env.schema`, fail-fast)

`STORAGE_ENDPOINT` (дефолт 127.0.0.1; в docker — `nodus-minio`),
`STORAGE_PORT` (9000), `STORAGE_USE_SSL`, `STORAGE_BUCKET` (nodus-files),
`STORAGE_ACCESS_KEY`/`STORAGE_SECRET_KEY` (сервисная учётка),
`STORAGE_URL_SECRET` (≥32, ≠ JWT_SECRET), `STORAGE_URL_TTL_SECONDS` (86400),
`STORAGE_STALE_UPLOAD_AGE_HOURS` (24 — порог возраста брошенной загрузки),
`STORAGE_STALE_UPLOAD_INTERVAL_HOURS` (24 — период прохода уборки).
Офис (#138): `OFFICE_ENABLED` (default false), `OFFICE_EDIT_ENABLED`
(default true — правит любой участник беседы),
`OFFICE_JWT_SECRET` (обязателен при enabled), `OFFICE_INTERNAL_URL`
(api→DS, в docker `http://documentserver`), `OFFICE_API_INTERNAL_URL`
(DS→api, в docker `http://nodus-api:3001`), `OFFICE_MAX_VIEW_BYTES` (50 МБ).
Производные (#139): `GOTENBERG_URL` (пусто — конвейер выключен; в docker
`http://gotenberg:3000`, песочница live-stack — `http://127.0.0.1:3100`).

## Конвейер производных (#139)

PDF-копии офисных документов (fallback-просмотр при лежащем движке) в фоне:
`file_derivatives` (уникальность fileObject+version+kind — ключ генерации =
версия; правки ONLYOFFICE перегенерируют). Триггеры — подтверждение вложения
(подписка `events/attachment-sent.handler.ts` на `chat.message_sent`, I3), письма
(`events/letter-received.handler.ts`), файлы задач (`events/task-attachment-derivatives.handler.ts`
на `task.attachment_added`, #495) и новая версия (office-callback). BullMQ-воркёр `derivatives/` (concurrency 1)
конвертит через Gotenberg word/presentation-семейство; таблицы (xlsx/ods/
csv/tsv) намеренно НЕ конвертятся (спека: PDF-простыня — антипаттерн),
единый список — `contracts/files/attachment-preview` (`isPdfDerivativeCandidate`,
его же читает DTO-маппер чата для `pdfUrl`). Отдача — `GET /files/:id/
derivative/pdf` по подписи (ресурс `${id}:deriv:pdf`, выдаётся в DTO без
похода в БД; неготовая — 404). PNG-иконка первой страницы отложена: стек не
даёт (Gotenberg конвертит только в PDF). Уборка: `FilesTrashRepository.collectAndDeleteInTx`
сносит производные и дериваты вместе с оригиналом и переводит осиротевшие CAS-блобы
в `deleting` без сирот (#156, #1504).

## Контентная дедупликация CAS (`file_blobs`, ADR-0068, #1504)

Все загрузки через `FILE_STORAGE.save`, сохранения ONLYOFFICE и PDF-производные
идут через `ContentBlobService` + `FileBlobsRepository`:

- **Поколенческие ключи:** `files/blobs/<aa>/<bb>/<sha256>-<blobId>` (в SILO —
  `Content-Type: application/octet-stream`, клиентский MIME отдаётся из БД) и
  временный `files/staging/<uploadId>`. Уникальный `<blobId>` исключает гонку
  между `DeleteObject` старого поколения и новой загрузкой того же `sha256`.
- **Двухуровневая загрузка (`storeStream`):** `<= 4 MiB` (в рамках глобального
  бюджета `64 MiB` на процесс) — однопроходный буфер + SHA-256 (дубль = `0` S3 IO);
  `> 4 MiB` или при исчерпании RAM-бюджета — потоковый `MinioStorageDriver.putWithHash`
  (`partSize = 5 MiB`) в `files/staging/<uploadId>` → при дубле привязка без
  `CopyObject`, иначе серверный `CopyObject` и гарантированное удаление staging в `finally`.
- **Порядок блокировок и удаление:** строго `file_objects (ORDER BY id) → file_blobs (ORDER BY id)`.
  После удаления строк вызывается `markOrphanedBlobsDeletingInTx` (`NOT EXISTS` по
  3 таблицам → `state = 'deleting'`), затем после `COMMIT` — сброс `metaCache` (с эпохой
  `metaCacheEpoch` против `inFlight`-гонки) и fail-soft `finalizeDeletingBlobs` (`driver.remove`
  с проверкой массива частичных ошибок S3 → `DELETE FROM file_blobs WHERE id = ANY(...) AND state = 'deleting'`).
  Ночной `FilesTrashPurgeSweeper` дочищает зависшие `deleting` (> 5 мин, с `skipIds`) и `files/staging/*` (> 2 ч, с лимитом).
- **Изоляция PDF/OCR-донорства и анти-оракул:** Gotenberg получает обезличенное имя `document.<ext>`,
  донорство PDF ограничено совпадением `owner_id` (0 межпользовательских оракулов `/CreationDate`
  и секретных проектов), OCR проверяет `isTextDenied(donor.fileId)` до 5 кандидатов с фильтром `kind`,
  а все 6 путей админки «Хранилище» при отсутствии `correspondence.view_confidential` считают
  CAS-метрики и отчётные `freedBytes` строго по видимому неконфиденциальному срезу.
- **Контракт для внешнего мигратора Bitrix24 (`#682`, `D:\NodusMigration\import-to-prod.mjs`):**
  1. Посчитать `sha256` (нижний регистр, 64 hex) и `size` файла из кэша коллектора.
  2. `SELECT id, storage_key FROM file_blobs WHERE bucket = $bucket AND sha256 = $sha256 AND state = 'active' LIMIT 1`.
     Если строка найдена — **пропустить заливку в SILO** и сразу создать `file_objects` + `file_versions` с `blob_id = id`, `key = storage_key`.
  3. Если не найдена — сгенерировать `newId = randomUUID()`, залить объект в SILO по ключу
     `files/blobs/${sha256.slice(0,2)}/${sha256.slice(2,4)}/${sha256}-${newId}` (`Content-Type: application/octet-stream`),
     выполнить:
     ```sql
     INSERT INTO file_blobs (id, bucket, sha256, storage_key, size, state, created_at, updated_at)
     VALUES ($newId, $bucket, $sha256, $storageKey, $size, 'active', NOW(), NOW())
     ON CONFLICT (bucket, sha256) WHERE state = 'active' DO NOTHING
     RETURNING id, storage_key;
     ```
     Если `RETURNING` пуст (параллельный воркер успел вставить раньше) — перечитать `id, storage_key`
     победителя из `file_blobs WHERE bucket = $bucket AND sha256 = $sha256 AND state = 'active'`
     и **удалить свой лишний объект** `...-${newId}` из SILO (чтобы не копить сирот).
  4. Вставить `file_objects` и `file_versions (v1)` с `blob_id` и `key = storage_key` победителя.

## События и аудит

- `file.version_created` (payload: fileId, version, size, mime) — из колбэка
  ONLYOFFICE, outbox-запись в транзакции версии (I9). Жизненный цикл загрузки
  — деталь потребителя (событие chat `message_sent` уже несёт вложения).
- Аудит: `files.office_save` (actor null — система, детали: версия/статус);
  `files.office_save_rejected` (версия не создана — все редакторы
  деактивированы); `files.office_drop_failed` (постоянный отказ Command
  Service при деактивации); действия пользователей — на эндпоинтах
  потребителя (`chat.attachment_upload`/`chat.attachment_cancel`).

## Тесты

- Интеграционный `chat-attachments.integration.test.ts` (upload→download на
  живом S3 SILO) — приёмка #57; скипается без `STORAGE_ACCESS_KEY`; включает
  файл 64 МиБ + 1 байт — multipart-путь клиента хранилища (#713).
- Интеграционный `files-office-callback.integration.test.ts` (AUD-015):
  два параллельных колбэка с разным содержимым на живых PostgreSQL и S3 —
  обе версии сохранены, объекты уникальны, размер объекта равен размеру в
  строке версии; повтор колбэка версию не плодит.
- Интеграционный `files-stale-uploads.integration.test.ts` (#715): загрузка
  инициируется напрямую клиентом хранилища (брошена, без abort), уборка на
  живом S3 отменяет её по порогу возраста, свежую не трогает.
- Unit: `minio-storage.driver.test.ts` (сбой put → отмена незавершённой
  загрузки и удаление объекта, #713), `stale-multipart.sweeper.test.ts`
  (порог возраста из конфига, свежие/бездатные не трогаются, сбой отмены не
  валит проход, метрика в логе, #715), `office-session.service.test.ts`
  (права/форматы/лимиты/ключи), `office-callback.service.test.ts` (статусы,
  дедуп lastsave, устаревшие ключи, сверка байт; гонка — уникальные ключи
  попыток, дедуп под замком, компенсация объекта, P2002),
  `signed-url.service.test.ts` (подпись/TTL/чужой ресурс/версии).
- E2E `tests/e2e/specs/viewer-live.spec.ts`: pdf.js-канвас + офисная ветка
  (редактор при включённом движке / карточка-фолбэк при выключенном).
