# Модуль `kb` — «База знаний»

Реализация корпоративных и проектных баз знаний Nodus (#1208, ADR-0059).

## Ответственность и границы

- **Сущности:** `kb_spaces` (корпоративные и проектные 1-к-1 с проектом), `kb_space_access` (правила доступа по ролям, подразделениям с подотделами и сотрудникам), `kb_project_links` (ярлыки корпоративных справочников в проектах), `kb_pages` (дерево папок и статей в каноническом GFM Markdown + `content_sha`), `kb_page_revisions` (append-only история версий), `kb_page_files` (plain UUID привязка к `file_objects`, I3).
- **Изоляция (I3/I6):** модуль не имеет FK на таблицы `projects`, `roles`, `departments`, `file_objects`. Чтение чужих модулей — строго через порты (`PROJECT_READER`, `ROLE_MEMBERSHIP_READER`, `ORG_STRUCTURE_READER`, `USER_PROFILE_READER`, `FILE_STORAGE`, `FILE_OBJECT_READER`, `FILE_TEXT_READER`).
- **Экспорт наружу:**
  - `KbPortsModule` → `KB_VISIBILITY_READER` (импортируется в `SearchModule` для pre-filter видимости и фильтра `spaceIds`).
  - `@Global KbFileAccessModule` → `KbFileAccessContributor` (`fileAccessContext = 'kb'`) для `FileAccessRegistry`.
  - `KbSearchSourceProvider` (`searchSourceType = 'kb_page'`) — регистрируется автоматически в `SearchSourceRegistry`; индексирует опубликованные статьи, заполняет `attachmentFileIds` и `linkedFileIds` (для таблицы связей `search_document_files`, #1833), подмешивает текстовые выдержки OCR вложений через `FILE_TEXT_READER` в `keywords` (вес C, ниже собственного текста статьи) и поддерживает `loadByFile(fileId)` для переиндексации после завершения OCR (#1250).
- **Синхронизация вложений со `search` (#1250) и «Хранилищем» (#1709):** `KbFilesService.uploadFile` и `KbFilesService.deleteFile` для опубликованных статей публикуют `kb.page.updated` в той же транзакции outbox (I9), а фоновый `file.ocr_requested` ставится только для опубликованных статей с опубликованными предками в открытых неархивных БЗ/проектах (ADR-0050). `KbFileAccessContributor` реализует fail-closed `isTextDenied` / `textDeniedFileIds` и выставляет `textDenied: true` для закрытых контекстов, `KbProjectPrivacyHandler` очищает текстовый кэш при смене видимости проекта (`open → secret`), `KbStorageUsageContributor` классифицирует файлы по раздельным доменам (`secret_project` / `restricted_kb`), а `KbFilePurgedHandler` удаляет осиротевшие строки `kb_page_files` при `file.purged` и актуализирует поиск.
- **Системное руководство и автосинк (`docs/guide/`, #1209):** поле `kb_spaces.is_system` защищает системную базу «Руководство по Nodus» (`KB_SYSTEM_GUIDE_SPACE_ID`) режимом только чтение (`readOnlyReason: 'system_managed'`) даже от `kb.manage_all` и кураторов. При старте API (`KbGuideSyncService`, `OnApplicationBootstrap`, пропуск в `NODE_ENV=test` и `NODUS_WORKERS_DISABLED`) под транзакционной блокировкой `pg_advisory_xact_lock` сверяется `docs/guide/manifest.json` + Markdown-статьи (копируются в Docker-образ `apps/api/Dockerfile`) с БД по `contentSha`: обновляются только изменившиеся узлы, публикуются `kb.page.*` в outbox → `search_documents` и `search_chunks` переиндексируются автоматически.
- **Целостность прав, мутаций и realtime (#1709, #1873):**
  - Комбинация `readMode = 'restricted'` + `editMode = 'all'` запрещена на всех слоях (Zod, `KbSpacesService`, SQL `CHECK` `kb_spaces_restricted_read_no_edit_all_chk`, defense-in-depth в `KbAccessService`); куратор и сотрудники в правилах доступа проверяются на активность через `USER_PROFILE_READER.filterActiveUserIds` (уволенные и приглашённые отклоняются); при создании корпоративной БЗ без права `kb.manage_all` и пустом `curatorId` (`undefined`/`null`) куратором автоматически назначается создатель.
  - `KbDashboardProvider.rbacSql()` проверяет всю цепочку предков `parent_id` рекурсивным CTE для читателей без `canEdit`.
  - Мутации страниц и вложений перечитывают состояние страницы и базы под блокировками (`lockSpaceTree` / `lockPage`), требуют `status === 'archived'` при `restorePage`, поддерживают `expectedVersion` и пересчёт поддерева `pathLabel` при `restoreRevision`, а осиротевшие файлы переводят в корзину `FILE_STORAGE.trash` атомарно.
  - `KbAudienceService` рассчитывает realtime-маршрутизацию всех событий `kb.*` (broadcast только для открытых неархивных баз и опубликованных страниц под опубликованными предками; ограниченные/архивные/секретные базы и черновики — строго адресно через `audience`). В облачном контуре ИИ-ассистента (`AiPrivacyContext`) корпоративные БЗ с `readMode = 'restricted'` исключаются наряду с проектными БЗ закрытых проектов и черновиками/архивом (#2038).
- **Отключаемость (I10):** все контроллеры закрыты `@RequireFeature('kb')`, `KbVisibilityProvider` и `KbFileAccessContributor` проверяют флаг `kb`.

## Задел для следующих фаз

- **#1384 (наполнение «Руководства по Nodus»):** подробные пользовательские статьи в `docs/guide/` по всем рабочим модулям портала.
- **#1210 (ночная ИИ-курация):** `curator_id` на базах знаний и папках/статьях, история версий и редактор Tiptap.
