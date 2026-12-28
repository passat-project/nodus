# Модуль search (ядро)

Единый поиск по порталу (#952): проекция `search_documents` и одно окно
Ctrl+K (без рабочего листа — вердикт владельца 18.11.2026). Ядро, без
фичефлага (I10). Архитектура — ADR-0052.

## Назначение

Ищет по восьми источникам: задачи, письма (метаданные), сообщения чатов,
проекты, папки структуры проектов (`project_node`, #1395), прикреплённые файлы (`file`, #1833), сотрудники и опубликованные статьи базы знаний (`kb_page`, #1208 / ADR-0059).
Для задач, писем, проектов и папок в `keywords` и `payload.attrs` также индексируются безопасные не-ссылочные кастомные атрибуты (`text`, `counter`, `number`, `money`, `link`, `enum` в одиночном и множественном режиме; ссылочные типы исключены во избежание утечки скрытых сущностей, #1395, #1748).
Файлы (`file`) индексируются провайдером `FileSearchSourceProvider` по имени, нормализованным токенам имени, расширению и извлечённому тексту из `file_text_pages`; видимость файла проверяется строго pre-filter через таблицу связей `search_document_files` и видимость его родительских сущностей (`task`/`letter`/`message`/`kb_page`). Векторная база `search_chunks` (`pgvector`) и локальный стек `ai-search` описаны в разделе ниже (ADR-0062, заменил облачное исключение ADR-0032).

Подробный план и решения — issue #952, пакеты P0–P4, дополнение #1395.

## API

| Метод | Путь                                 | Назначение                                                                                                                                                                                     |
| ----- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET   | `/api/v1/search`                     | Поиск по проекции: `q`, `mode` (`instant` \| `semantic`), `types`, `projectId`, `boostProjectId`, `conversationId`, `spaceIds`, `from`, `to`, `sort`, `cursor`, `limit`, `excludeConfidential` |
| GET   | `/api/v1/search/mention-suggestions` | Свежие подсказки сущностей (≤ 4 на группу `task`/`letter`/`project`/`project_node`) для `++`/`@@` и окна «Ссылка» в чате (#1395); `projectId` поднимает сущности видимого проекта              |

- `conversationId` (#956) — поиск по сообщениям одной беседы (панель внутри
  открытого чата): pre-filter `doc.conversation_id` во всех ногах/фасетах;
  строки других типов без `conversation_id` в такую выдачу не попадают.
  Видимость по-прежнему pre-filter членства — чужая беседа даёт пустую
  выдачу, а не 403.
- `spaceIds` (#1250) — фильтр по конкретным базам знаний (CSV/массив UUID):
  пересекается с `KB_VISIBILITY_READER.readableSpaceIds` строго в `pre-filter`
  (чужой UUID не раскрывается и даёт пустую выдачу по БЗ). При передаче без
  прочих типов сужает выдачу до `kb_page`, при передаче вместе с другими типами —
  сужает ветку `kb_page`.
- `excludeConfidential` (#1277) — optional `true|false`: жёсткий pre-filter
  `doc.confidential = false` во всех ногах/счётчиках. ИИ-ассистент всегда
  передаёт `true` (конфиденциальные тексты не уходят облачной LLM ни в
  `instant`, ни в `semantic`); UI флаг не передаёт — поведение поиска портала
  по умолчанию не меняется.

- Маршрут без `@RequirePermissions` осознанно: доступ фильтруется видимостью
  каждого источника в сервисе (pre-filter портами), причина — в
  `apps/api/src/rbac-inventory.reasons.ts`.
- Ошибки: `VALIDATION_FAILED` (q < 2), `SEARCH_TIMEOUT` (504 —
  `statement_timeout` 3 с, Postgres 57014 / Prisma P2028).
- Только чтение: идемпотентно по природе, `Idempotency-Key` не требуется.

## Данные

- `search_documents` — проекция: одна строка = один источник (PK
  `source_type, source_id`), текст (title/body/keywords), контексты
  (`project_id`, `space_id`, `conversation_id`, `counterparty_id`, `author_id`,
  `participant_ids`, `attachment_file_ids`), флаги `confidential`/`registered`, `acl_kind` (в т.ч. `kb`),
  `payload` (номер/рег. номер/шифр/seq или `spaceId`/`spaceKind`/`pathLabel` для БЗ),
  даты источника. Заполняется только провайдерами модулей-источников (исключение
  для чтения вложений — постраничные SQL-джойны к `file_text_pages`/`file_text_extracts`/`file_objects` ядра `files`, см. ниже).
- `search_document_files` (#1833) — таблица связей `(file_id, source_type, source_id)` между индексированными родителями (`task`, `letter`, `message`, `kb_page`) и их прикреплёнными файлами; синхронизируется атомарно в транзакции `SearchIndexRepository.apply/remove` и служит единственным источником SQL pre-filter видимости и безопасной гидрации контекста для `source_type = 'file'`.
- `search_queries` — аналитика запросов (actor, query, types, project,
  период, result_count, took_ms, hint). Пишется best-effort после ответа;
  падения по `504 SEARCH_TIMEOUT` также фиксируются best-effort с `hint = 'timeout'`
  и `result_count = 0` (#1774).
- Индексы: FTS по **раскрытому выражению** `setweight(to_tsvector('russian', …))`
  (SQL-функция `search_tsv` инлайнится — индекс на вызове функции planner не
  видит; миграция `20261201130000_search_tsv_index_fix`), триграммы `pg_trgm`
  по `title` (только оператор `<%`, порог — `SET LOCAL` в запросе), btree по
  точным ключам `payload->>'number' | 'regNumber' | 'code'`, частичным btree
  `lower(payload->>'regNumber' | 'code') text_pattern_ops WHERE ... IS NOT NULL` (#1695),
  btree `lower(title) text_pattern_ops` (равенство/префикс точной ноги), GIN по
  `participant_ids`, btree под скан и pre-filter. Миграции
  `20261201120000_search_core` + `20261201130000_search_tsv_index_fix` +
  `20270104100000_search_exact_prefix_indexes`.
- Золотая матрица видимости и `EXPLAIN`-гейт живут в `test/integration/search.integration.test.ts`
  и `test/integration/search-semantic.integration.test.ts`.

## Видимость (P2)

Pre-filter до ранжирования и лимита: `ProjectViewScope`
(`PROJECT_READER`), наборы задач (`TASK_VIEWER_READER` — те же ветви, что
`visibleTasksWhere`, включая точечный доступ внешних участников закрытых проектов только к своим активным задачам `systemState !== 'closed'`, #1794, и фильтрацию ограниченных типов задач #437 по
`payload.typeId`: `restrictedTypeIds` закрывает ветки открытого проекта и
`task.view_all`, а `typeRoleAllowedTypeIds` открывает неконфиденциальные
задачи типа выбранным ролям; `NULL` у `payload->>'typeId'` не режется),
беседы (`CHAT_MEMBERSHIP_READER.readableConversationIds` =
членство без hidden ∪ чаты задач, где пользователь — решающий; гейтованный
`TASK_CHAT_READER.deciderTaskIds`), письма — формулой по полям проекции
(регистратор/адресат/участники/конфиденциальность/«Новые»), сотрудники —
`directory.read` + активность, база знаний (`kb_page`) — `KB_VISIBILITY_READER.readableSpaceIds`
(pre-filter `doc.space_id = ANY(...)` по доступным корпоративным и проектным БЗ, при
выключенном флаге `kb` возвращает пустой набор). Никакого post-filter: невидимое
не участвует в выдаче и фасетах.

## Аналитика и эксплуатация

- `search_queries` хранит текст запроса (может содержать чувствительные
  строки): доступа из UI нет, хранение 90 дней, чистка вручную SQL по
  `created_at`; в логи текст запроса не пишется — access-лог API вырезает
  query string `/search` (`core/logging`, сериализатор req), nginx для
  `/api/` access-log не ведёт (`infra/nginx/web.conf`, security-аудит #952).
- Бэкфилл — CLI `pnpm search:reindex` (`--type=task|letter|message|project|project_node|employee|kb_page|file`,
  поддерживает CSV-список, например `--type=message,file`, `#1774`, `#1833`; `--rebuild`; `--with-embed`):
  скан провайдеров пачками 500, upsert идемпотентен, запускается с
  `NODUS_WORKERS_DISABLED=1` (не поднимает фоновые воркеры и поллеры outbox/WS).
  По умолчанию перестраивает только FTS-проекцию `search_documents` и чистит
  удалённые/конфиденциальные `search_chunks`, **не** заливая массово очередь `search-embed`
  в Redis (защита от Redis OOM, `#1861`); для явной постановки задач эмбеддинга передаётся
  `--with-embed`, а для векторизации существует отдельный дозированный `pnpm search:embed-backfill`
  (поддерживает `file`, фильтр `ai_excluded = false` и контроль глубины очереди `--max-queue`).
  После выкатки — шаг runbook `docs/runbooks/prod-update.md`.
- Откат: удалить код, таблицы остаются (expand-only).

## Индексация (P2)

Обработчики outbox: `task.created/updated/assigned/participants_changed/type_changed/deleted`
(`task.type_changed` обновляет `payload.typeId` для фильтрации ограниченных типов, #437),
`chat.message_sent/edited/deleted/poll_edited/voice_transcribed`, `chat.conversation_deleted` (полная очистка документов, чанков и `search_chat_backfill_state` удалённой беседы, #1688),
`correspondence.letter_received/registered/stage_changed/sent/updated/participants_changed/relations_changed/deleted`,
`file.text_extracted` (переиндексация писем, сообщений чата и статей БЗ после фонового OCR, #1246, #1250),
`file.text_purged` (синхронное удаление векторных чанков `search_chunks` по `fileIds` и переиндексация связанных сообщений при очистке кэша текста конфиденциальных вложений, ADR-0050, #1264), `project.created/updated`,
`directory.user.created/updated/deactivated/activated`,
`directory.department.updated/archived`, `directory.position.updated/deleted`,
`kb.page.created/updated/published/moved/archived/restored/deleted`,
`kb.space.archived/restored` (`SearchIndexKbHandler`).
Один runner на группы событий (`eventTypes` на типе конструктора — O1).
Upsert идемпотентен по `source_updated_at`; tombstone (`deleted: true`)
удаляет строку: мягко удалённые задача/письмо/сообщение, архивный проект,
деактивированный сотрудник, черновые/архивные статьи БЗ и ветки под черновиками.
Провайдеры: `tasks/ports/task-search-source`,
`correspondence/search/letter-search-source`, `chat/search/message-search-source`,
`projects/ports/project-search-source`, `directory/users-search-source`,
`kb/kb-search-source.provider`.

## Границы

- Окно поиска — веб-фича `apps/web/src/features/search/` (P1), пункта в левой
  рейке нет (решение владельца Д2).
- Поиск внутри открытого чата (#956, #1964) — клиентская панель мессенджера и
  карточек задач/писем/проектов/сотрудников поверх ЭТОГО API (`types=message&conversationId=…`);
  серверная часть здесь, UI — `shared/chat/chat-search-panel.tsx`. При вводе ≥ 2 символов в
  «Избранном» серверный поиск также ищет по всей истории собственных записей и закладок (а
  `conversationLabel` подписывает личную беседу `isSelfNotes` как «Избранное»).
- **Стоп-префиксы, подстроковый fallback внутри беседы и ускорение широких запросов (#1695, #1964):**
  - `buildWordsPrefixSqlExpr` (`search-query-tsq.sql.ts`) сохраняет префиксный поиск для последних токенов длиной ≥ 3, совпавших со стоп-словами словаря `russian` (`раз` → _разработка_, `про` → _проект_, `под` → _подпись_), подставляя `COALESCE(NULLIF(to_tsquery('russian', last), ''::tsquery), to_tsquery('simple', last))` без выдачи самих одиночных стоп-слов; если запрос целиком из стоп-слов (`hasExactSearchTerms === false`) и FTS вернул `0`, отдаётся `hint: 'stopwords'`.
  - `buildCountsSql` (`search-query-counts.sql.ts`) разносит `doc_fts_matches`, `doc_exact_matches`, `doc_trgm_matches` и `doc_cp_matches` в отдельные CTE с `UNION ALL` (исключая пересчёт `to_tsvector()` на CPU при `BitmapOr` на 1.7M+ строк), а `fts_leg` (`search-query.sql.ts`) при `sort='newest'` отбирает топ-300 по `source_created_at DESC` ДО `ts_rank_cd` и при `ftsMatches > 3000` (`capFtsCandidates`) ограничивает скан до `LIMIT 3000` перед `ts_rank_cd`.
  - `searchConversationSubstring` (`search-query-conversation-substring.sql.ts`) срабатывает только внутри одной беседы (`conversationId`), когда FTS вернул `0` для значимого запроса (`hasExactSearchTerms === true`), и находит подстроки внутри слов (`etrov` в `i.petrov@example.com`, куски шифров) с нормализацией `ё ↔ е` и строгим `baseFilter`.
  - Единый хелпер умного поиска для серверных списков (`core/search/smart-search-sql.ts`) и общая грамматика токенов `prepareSmartSearchTokens` (`@nodus/contracts`) унифицируют многословный поиск, `ё ↔ е` и игнорирование разделителей в шифрах/номерах между API и клиентскими пикерами (`filterSmartSearch`).
- **Поиск по содержимому вложений и OCR (#1246, #1250, #1281, #1774):** `LetterSearchSourceProvider`,
  `MessageSearchSourceProvider` и `KbSearchSourceProvider` подмешивают выжимки первых
  страниц через порт `FILE_TEXT_READER`, а `attachment_file_ids` подключает постраничную
  ногу `file_pages_leg` и CTE `att_matches` по `file_text_pages`:
  - для `file_text_pages` используется отдельный `att_tsq` (префикс `:*` только для токенов ≥ 3 символов, с сохранением 2-символьных марок/шифров точными в `AND`-цепочке вроде `АС & договор:*`, чтобы короткие 2-буквенные запросы вроде «Ша» не матчили десятки тысяч страниц PDF);
  - при наличии узкого скоупа (`conversationId`/`projectId`) в начале транзакции один раз собираются уникальные `file_id` вложений этого скоупа (`≤ 5 000`): при 0 вложений ветки `file_text_pages` пропускаются за 0 мс, при 1..5 000 передаются явным bind-массивом `ftp.file_id = ANY($arr::uuid[])` для `BitmapAnd`;
  - FTS-ветки (`att_matches`, `file_pages_leg`) ограничены двухступенчатыми `MATERIALIZED` CTE (`LIMIT 1500` страниц → `LIMIT 350` живых `file_id`) ДО одиночного GIN overlap `doc.attachment_file_ids && ...` (в `file_pages_leg` и `attachmentTrgmCandidatesSql` отбор `search_documents` вынесен в отдельный `MATERIALIZED` CTE + in-memory `unnest`, исключая `O(F²)` GIN Nested Loop; в `att_matches` действует независимый `LIMIT 1001` на каждый активный тип `letter`/`message`/`kb_page`), с `doc.confidential = false AND doc.ai_excluded = false`, `SET LOCAL random_page_cost = 1.1` и пометками сниппета `[стр. N]` / `[скриншот]`;
  - мягкий `pg_trgm` fallback (`attachmentTrgmCandidatesSql`, порог `0.55`, `LIMIT 200` страниц до джойна с `search_documents`) в глобальном поиске ограничен 1–2 словами (в узком скоупе — до 4 слов) и выполняется внутри `SAVEPOINT att_trgm_sp` с изолированным таймаутом `700ms`: при таймауте откатывается только savepoint, а основной поиск возвращает результаты без `504`.
- **Префиксный поиск по логинам, email и доменам с точкой (#1801):** `search-compound-tokens.ts` (`buildPrefixTsQueryParts`) разделяет префиксный запрос на обычные слова (`to_tsquery('russian', ...)` со стеммингом) и валидные составные ASCII-токены с `.`/`@` (`CAST(... AS tsquery)` в кавычках `'...':*`), благодаря чему `a.pu`, `a.puz`, `a.puzi`, `a.puzikov`, `a.puzikov@pass`, `nodus.b`, `1.2` ищутся по существующему GIN-индексу `search_documents_tsv_expr_idx` без ложных матчей (`pu:*`) и без синтаксических ошибок на мусорной пунктуации (`a.`, `.`, `a..b`). Порог `minPrefixLength = 3` для `file_text_pages` считается по буквенно-цифровым символам (защита коротких OCR-запросов `#1774` сохранена). При индексации (`partitionSearchDocumentsForApply` → `extractDotTokenKeywords`) суффиксные сегменты после `.`/`@` (`a.puzikov` → `puzikov`, `a.puzikov@passatproekt.by` → `puzikov passatproekt.by`, `sub.nodus.by` → `nodus.by`, с отсечением TLD и файловых расширений) дописываются в хвост `keywords` (вес `C`), позволяя искать и по части логина/домена после точки (для старых строк в БД — `pnpm search:reindex`).
- **Автосмена раскладки клавиатуры (`QWERTY ↔ ЙЦУКЕН`, #1807):** при пустой выдаче по всем доступным типам (или при стоп-словном исходном запросе) `SearchService` через `trySearchLayoutFallback` и общее ядро `packages/contracts/src/search/keyboard-layout.ts` (`getLayoutFallbackQuery`) повторяет `instant`-поиск с переключённой раскладкой (`тщв` → `nod`, `фюзгя` → `a.puz`, `ghbdtn` → `привет`, `GG-123` → `ПП-123`), пересчитывая `likePrefix`, `digits` и `counterpartyIds`. Обычные успешные запросы и запросы, упавшие по `504 SEARCH_TIMEOUT`, не дублируются; при срабатывании fallback ответ содержит `correctedQuery`, сниппеты строятся по нему, а в `search_queries.hint` фиксируется `'layout_switched'`.
- **Индексация шифра проекта (#1774):** системный атрибут «Шифр» (`SYSTEM_FIELD_IDS.projectCode`) индексируется в `payload.code` и начало `keywords` у проектов (`ProjectSearchSourceProvider`, через `reader.refs` с fallback на `codeOf(customFields)`) и их задач (`TaskSearchSourceProvider`), задействуя частичный B-tree индекс `search_documents_code_lower_prefix_idx`; при смене шифра проекта `SearchIndexRunner` каскадно переиндексирует задачи проекта.
- **Ранжирование `mode=instant` (#1833):** `ts_rank_cd(..., 5)` (нормализация по длине `1 + log(len)` + близости слов) с BM25-подобным насыщением `r / (r + 0.18)`; окно `fts_leg` (`LIMIT 300`) сортируется с учётом свежести, чтобы свежие короткие сообщения не вытеснялись на частых словах; OCR-выдержки сообщений/писем/БЗ хранятся в `keywords` (вес `C`) отдельно от собственного текста `body` (вес `B`), а `file_pages_leg` для не-файловых сущностей имеет понижающий вес `0.55`; добавлены разделение строгого равенства и префикса в `exact_leg` (`×1.45` vs `×1.15`), буст точного совпадения словоформы (`×1.20`) и фразы `phraseto_tsquery` (`×1.35`), усиленный time-decay для сообщений (`0.35..1.00`, τ = 14 дн.), буст авторства сообщений (`×1.12`) и приоритет собственного `body` в сниппете перед `[стр. N]`.
- **Проектные чаты и самостоятельные каналы (#1833, ADR-0050):** `project_chat`, `project_node` и `project_channel` с `projectId` определяют `confidential`/`ai_excluded` по реальной видимости проекта (`open` → индексируются в `search_chunks` и `mode=semantic`, `secret`/отсутствующий проект → fail-closed `confidential = true, ai_excluded = true`, каскад `open ↔ secret` обновляет документы, чанки и связанные `file`-строки); самостоятельные каналы `project_channel` без `projectId` (например, «Замечания Нодуса») открыты для умного поиска (`confidential = false`), а доступ к ним ограничен pre-filter членства.
- **Двухрежимный гибридный поиск (#1252, #1275, #1431):** `mode=instant` (по умолчанию, < 80 мс, без сетевых вызовов к моделям; при контекстном сужении по `spaceIds` или `conversationId` `SearchVisibilityService` пропускает расчёт ACL остальных доменов fail-closed) и `mode=semantic` (параллельно лексический топ-40 + `pgvector` топ-40 с единым `pre-filter` `baseFilter` и жёстким исключением `doc.confidential = false AND doc.ai_excluded = false` → RRF `k=60` → кросс-энкодер `BAAI/bge-reranker-v2-m3` по живому тексту топ-25 ≤ 1 050 знаков → монотонная гибридная калибровка `combineRerankAndVectorScore` в `[0.00, 0.99]`; `SearchSemanticCache` кэширует векторы запросов на 10 мин и лёгкие ключи отранжированных кандидатов без контента на 2 мин под пагинацию по курсору с живой перепроверкой `baseFilter`/`confidential = false`/`ai_excluded = false` через `findSemanticDocsByKeys`, а `SearchIndexRepository.apply` пишет пачку одним дедуплицированным multi-row `INSERT ... ON CONFLICT DO UPDATE`). Сущности без записей в `search_chunks` не пропадают; при недоступности или ошибке/таймауте `embed`/`rerank` выполняется мягкий fallback на `instant` (`degradedToInstant: true`) без HTTP 500. В `search_queries` логируется `mode` и `took_ms` (миграция `20261207140000_search_queries_mode`).

## Единая векторная база `search_chunks` и локальный стек (#1251, ADR-0062)

- **Инфраструктура (`ai-search`):** полностью локальный контур (I11) — `nodus_embed` (`Qwen3-Embedding-4B-Q4_K_M`, Matryoshka `1024d`, `--embedding --pooling last --ctx-size 2048 --ubatch-size 2048`) и `nodus_rerank` (`BAAI/bge-reranker-v2-m3-Q8_0`, encoder-only, `--reranking --pooling rank --ctx-size 2048`) в сети `nodus_internal`. При `SEARCH_SEMANTIC_ENABLED=false` подключаются `Noop`-провайдеры (`AiSearchModule`), портал работает без GPU.
- **Порты (`core/ports/`):** `EMBEDDING_PROVIDER` (`embedDocuments` без префикса, `embedQuery` с `Instruct:` префиксом, Matryoshka `1024d` + L2-нормализация), `RERANKER_PROVIDER` (`/v1/rerank`, `sigmoid`-калибровка логитов в `0..1`), `AI_SEARCH_PRIORITY_GATE` и `AI_SEARCH_TIMEOUTS` (#1262).
- **Приоритет GPU и настраиваемые таймауты (#1262):** in-process шлюз `AiSearchPriorityGate` даёт строгий приоритет `Interactive > Background`: `SearchSemanticService` и прямой `embedQuery` удерживают приоритет на весь пайплайн + 2-секундный cooldown (без cooldown при сбое/отмене), а фоновый `embedDocuments` шлёт микро-батчи (`EMBEDDING_BATCH_SIZE=2` по умолчанию) и уступает GPU перед каждым шагом (с anti-starvation порогом 20 с). Интерактивные и фоновые таймауты настраиваются через `SEARCH_SEMANTIC_EMBED_TIMEOUT_MS` (5 000 мс), `RERANKER_TIMEOUT_MS` (6 000 мс) и `EMBEDDING_TIMEOUT_MS` (45 000 мс).
- **Таблица `search_chunks` (`pgvector` v0.8.7, #1264, #1269) и `search_chat_backfill_state`:** единая для `Ctrl+K`, БЗ (#1209) и ИИ-ассистента (#889); колонка `embedding halfvec(1024)` (float16, 3× экономия RAM HNSW), глобальный HNSW-индекс `halfvec_cosine_ops (m=16, ef_construction=64)` + выделенный partial HNSW-индекс `search_chunks_kb_embedding_hnsw_idx WHERE source_type = 'kb_page'`, колонки `cluster_message_ids UUID[]` (partial GIN), `conversation_id`, `thread_root_id` (partial B-tree `search_chunks_chat_scope_idx`) и `has_root_context` (синхронный снос только чанков треда с выдержкой корня без затрагивания окон `1..N`) для обслуживания чатов без `JOIN search_documents`; таблица `search_chat_backfill_state` хранит водяной знак завершённого бэкфилла беседы под конкретную `embedding_model` (сбрасывается при `deleteByConversation` и не ставится для конфиденциальных бесед); запись защищена атомарным `WHERE EXISTS (search_documents.confidential = false AND search_documents.ai_excluded = false)` и MVCC-замком `FOR SHARE` по всем `cluster_message_ids`; итеративный скан `hnsw.iterative_scan = relaxed_order`, `ef_search = 100`, `hnsw.max_scan_tuples = 60000`, внешняя досортировка `distance + 0` под PG 18 и фильтрация живых незаражённых файлов `file_objects`.
- **Детерминированный чанкер (`chunks/search-chunker.ts`, `chunks/chat-episode-chunker.ts`):** Markdown-главы БЗ (`splitMarkdownIntoSections` + `headingSlug`), постраничная нарезка OCR PDF (≤ 850 = 1 чанк, длиннее ~750 с overlap 150, контекстная шапка ≤ 160 знаков `[Письмо/БЗ/Чат · Файл · стр. N/M]` с защитой имени файла и номера страницы), скриншоты `[Скриншот · ...]`, жёсткий запрет на `confidential = true` (ADR-0050). Текст чатов векторизуется через треды и детерминированные временные эпизоды (разрыв по паузе > 12 мин или смене 1-часового UTC-бакета, порог шума `< 60` знаков после `stripMentionTokens`, окна ≤ 850 знаков с перекрытием по 1 реплике, потоковый бэкфилл пачками ≤ 40 чанков, debounce 2 мин для хвоста (`changeDelay` ускоряет ожидающий джоб) и отдельные 5-секундные `pivot`-джобы для правок/удалений, плюс Parent–Child RRF-склейка в `SearchSemanticService` по `cluster_message_ids`, #1269); вложения чата векторизуются немедленно по `file_id`.
- **Инкрементальная очередь BullMQ `search-embed`:** приоритеты `fresh = 1` / `backfill = 10`, backpressure для фонового бэкфилла (`SEARCH_EMBED_MAX_BACKFILL_QUEUE=15000`, кэш глубины 3 с — при переполнении очереди `backfill` мягко пропускается, а живые события `fresh = 1` проходят всегда, `#1861`), `heartbeat: false` на воркере, динамическая упаковка батчей `≤ 1 200` знаков и fallback `2 → 1` / усечение при переполнении `--ubatch-size 2048`, debounce 2 мин для новых сообщений чата и 5 с (с синхронным сносом доправочного чанка) для правок/удалений/голосовых, мгновенное удаление чанков при tombstone/архивации/конфиденциальности. В `ChatEpisodeEmbedService` (#1278) действуют pre-flight проверка `search_documents` ДО расхода GPU (`findDocIndexStatus` с немедленным сносом `confidential` и ранним `SearchChunkProjectionLagError`), fair-бюджет `24` чанка на один проход и Progressive Append-Only Commit при TOCTOU-росте активной беседы с перепланированием догона через `hasMore: true` в `SearchEmbedWorker`. Автономный фоновый добор хвостов (`SearchEmbedAutonomySweeper` + `SearchEmbedAutonomyRepository`, `#1899`) раз в 15 мин (первый запуск через 3 мин; отключается `SEARCH_EMBED_AUTO_BACKFILL_ENABLED=false`) при глубине очереди `< 200` добирает до 100 неконфиденциальных (`ai_excluded = false`) документов без чанков текущей модели в порядке приоритета. CLI-бэкфилл: `pnpm --filter @nodus/api search:embed-backfill` (флаги `--type=...,file`, `--max-queue`, `--force-chats`).
- **Разблокировка #1209:** `SearchModule` экспортирует read-порт `KB_SEMANTIC_CHUNK_READER` (`searchKbChunks` с обязательным pre-filter `readableSpaceIds`, `doc.confidential = false` и `doc.ai_excluded = false`).
- **Усиление изоляции и консистентности индекса (#1709):**
  - `search_documents.ai_excluded` отделяет исключение из ИИ/векторизации/реранкера (включая задачи и письма секретных проектов) от `confidential`, чтобы участники секретного проекта находили свои обычные задачи/письма в `mode=instant`, но ни один их текст или чанк не попадал в `search_chunks`, `mode=semantic` или облачную LLM (дополнительно действует query-time фильтр по `allSecretProjectIds` при `excludeConfidential=true`).
  - `search_tombstones` (TTL 24 ч) и mark-and-sweep в `pnpm search:reindex --rebuild` исключают возврат удалённых документов и окно пустого индекса.
  - В `syncSourceChunks` замок `FOR SHARE` берётся на все `clusterMessageIds` чатового эпизода, а в `buildUpsertChunksBatchSql` действует DB-гарда живых незаражённых файлов (`file_objects` + `file_text_pages.ocr_status = 'ready'`).
  - Массовая переиндексация по БЗ/беседе/проекту выполняется потоковыми пачками (`forEachBy*`) с батчевой очисткой вложений и очередью `search-embed` в режиме fail-fast.
