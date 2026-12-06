# Модуль `kb` — «База знаний»

Реализация корпоративных и проектных баз знаний Nodus (#1208, ADR-0059).

## Ответственность и границы

- **Сущности:** `kb_spaces` (корпоративные и проектные 1-к-1 с проектом), `kb_space_access` (правила доступа по ролям, подразделениям с подотделами и сотрудникам), `kb_project_links` (ярлыки корпоративных справочников в проектах), `kb_pages` (дерево папок и статей в каноническом GFM Markdown + `content_sha`), `kb_page_revisions` (append-only история версий), `kb_page_files` (plain UUID привязка к `file_objects`, I3).
- **Изоляция (I3/I6):** модуль не имеет FK на таблицы `projects`, `roles`, `departments`, `file_objects`. Чтение чужих модулей — строго через порты (`PROJECT_READER`, `ROLE_MEMBERSHIP_READER`, `ORG_STRUCTURE_READER`, `USER_PROFILE_READER`, `FILE_STORAGE`, `FILE_OBJECT_READER`, `FILE_TEXT_READER`).
- **Экспорт наружу:**
  - `KbPortsModule` → `KB_VISIBILITY_READER` (импортируется в `SearchModule` для pre-filter видимости и фильтра `spaceIds`).
  - `@Global KbFileAccessModule` → `KbFileAccessContributor` (`fileAccessContext = 'kb'`) для `FileAccessRegistry`.
  - `KbSearchSourceProvider` (`searchSourceType = 'kb_page'`) — регистрируется автоматически в `SearchSourceRegistry`; индексирует опубликованные статьи, заполняет `attachmentFileIds`, подмешивает текстовые выдержки OCR вложений через `FILE_TEXT_READER` и поддерживает `loadByFile(fileId)` для переиндексации после завершения OCR (#1250).
- **Синхронизация вложений со `search` (#1250):** `KbFilesService.uploadFile` и `KbFilesService.deleteFile` для опубликованных статей публикуют `kb.page.updated` в той же транзакции outbox (I9), а при загрузке PDF/DOCX/изображений дополнительно ставят `file.ocr_requested` (`sourceKind: 'document'`).
- **Отключаемость (I10):** все контроллеры закрыты `@RequireFeature('kb')`, `KbVisibilityProvider` и `KbFileAccessContributor` проверяют флаг `kb`.

## Задел для следующих фаз

- **#1209 (RAG + ИИ-агент):** `content_markdown`, `content_sha`, `splitMarkdownIntoSections`, `KB_VISIBILITY_READER`, события `kb.page.*`, постоянные URL `/company/kb/pages/:id`.
- **#1210 (ночная ИИ-курация):** `curator_id` на базах знаний и папках/статьях, история версий и редактор Tiptap.
