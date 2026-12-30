# Модуль assistant — ИИ-агент портала

**Назначение.** Диалог сотрудника с ИИ-агентом по данным портала в пределах его прав.
Ф1 «Смотреть» — чтение; **Ф2 «Делать»** — карточки действий с подтверждением и
байпасом (ADR-0048), включая личный блокнот сотрудника (#900); Ф3 — интернет через
облачный MCP Exa (ADR-0046); навыки (Ф4), знания (Ф5) — следующие фазы эпика #889.
Канон архитектуры — ADR-0043 (каталог, сессии, границы), ADR-0044 (облачный
провайдер — временное исключение I11), ADR-0046/0047 (MCP), ADR-0048 (действия).

## Ключевое решение: инструмент = действие API портала

Инструмент описывает **операцию API** (метод + путь + zod-схема входа + компактная
проекция ответа), а не код доступа к данным. Исполнение — Fastify `inject` с
`Authorization` сотрудника: проходят те же guard-ы, права, валидация и идемпотентность,
что и из интерфейса. Второй бизнес-логики и сервисного токена нет (I2/I3/I8).

Запись — **жёсткий предохранитель** в коде, не в промпте (ADR-0048): инструмент
`kind: write` не вызывает API из цикла, а создаёт карточку `assistant_actions`
(«что будет сделано»); запись выполняет только сотрудник кнопкой «Выполнить» или
байпас прогона (`assistant_runs.auto_execute`). `ToolExecutorService.execute`
отклоняет запись (`ASSISTANT_WRITE_NEEDS_CONFIRMATION`), прямой путь один —
`executeWrite` из `AssistantActionsService`; `Idempotency-Key` = id карточки.
Каталог не регистрирует запись без `card` (тест `catalog.test.ts`).

## API

Все маршруты — под флагом `assistant` (I10) и правом `assistant.use` (I8), кроме
настроек провайдеров (право `portal.settings.manage`).

| Метод  | Путь                                                 | Назначение                                               |
| ------ | ---------------------------------------------------- | -------------------------------------------------------- |
| GET    | `/api/v1/assistant/sessions`                         | сессии сотрудника (последние 50)                         |
| POST   | `/api/v1/assistant/sessions`                         | новая сессия                                             |
| PATCH  | `/api/v1/assistant/sessions/:id`                     | переименовать / архивировать                             |
| DELETE | `/api/v1/assistant/sessions/:id`                     | удалить диалог (каскад)                                  |
| GET    | `/api/v1/assistant/sessions/:id/messages`            | история: вызовы инструментов и карточки действий         |
| POST   | `/api/v1/assistant/sessions/:id/messages`            | отправить сообщение → `202 { runId, messageId }`         |
| POST   | `/api/v1/assistant/actions/:id/execute`              | выполнить карточку → `{ action, continuationRunId }`     |
| POST   | `/api/v1/assistant/actions/:id/cancel`               | отклонить карточку (записей нет)                         |
| POST   | `/api/v1/assistant/actions/:id/undo`                 | отменить выполненное (удалить созданное)                 |
| POST   | `/api/v1/assistant/messages/:id/actions/execute-all` | «Выполнить все» пачки → `{ actions, continuationRunId }` |
| POST   | `/api/v1/assistant/messages/:id/actions/cancel-all`  | «Отменить все» пачки → `{ actions, continuationRunId }`  |
| POST   | `/api/v1/assistant/messages/:id/continue`            | «Продолжить сейчас» → `202 { runId }`                    |
| GET    | `/api/v1/assistant/memory`                           | блокнот сотрудника (до 50 записей)                       |
| DELETE | `/api/v1/assistant/memory/:id`                       | удалить запись блокнота (архив)                          |
| POST   | `/api/v1/assistant/transcribe`                       | голосовой запрос: multipart audio → `{ text }`           |
| GET    | `/api/v1/assistant/runs/:runId/stream`               | SSE прогона (`Last-Event-ID` для восстановления)         |
| GET    | `/api/v1/assistant/runs/:runId`                      | статус прогона (fallback)                                |
| POST   | `/api/v1/assistant/runs/:runId/cancel`               | остановить прогон                                        |
| GET    | `/api/v1/settings/ai`                                | провайдеры без ключей, дефолт, правила (админ)           |
| PUT    | `/api/v1/settings/ai`                                | полная замена настроек (админ)                           |
| GET    | `/api/v1/settings/ai/providers/:id/models`           | каталог `/models` провайдера                             |
| POST   | `/api/v1/settings/ai/providers/:id/test`             | проверка соединения и модели                             |
| GET    | `/api/v1/settings/ai/mcp`                            | MCP-серверы без ключей (равнозначные, админ)             |
| PUT    | `/api/v1/settings/ai/mcp`                            | полная замена реестра MCP-серверов (админ)               |
| POST   | `/api/v1/settings/ai/mcp/:id/test`                   | handshake MCP и список инструментов сервера              |

Голосовой ввод (#1300): `POST /assistant/transcribe` принимает multipart `durationMs` + файл (белый список аудио-MIME, 12 МБ / 5 мин), распознаёт через глобальный `STT_PROVIDER` (#1241) и возвращает `{ text }`; аудио не сохраняется в хранилище/БД — для проверки длительности через ffprobe временный файл удаляется сразу. WebM без записанной длительности контейнера (Chromium MediaRecorder) допускается по жёсткому лимиту размера — как в чате (#1172). При выключенном профиле `ai-stt` — 503 `ASSISTANT_STT_UNAVAILABLE`, при сбое провайдера — 502 `ASSISTANT_STT_FAILED`, нечитаемый контейнер или отсутствие аудиопотока — 422 `ASSISTANT_VOICE_UNREADABLE`, занятость приёма/GPU — 429 `RATE_LIMITED`.

## Продолжение после решения (#916)

Карточка — вопрос с последствиями, поэтому продолжение идёт **отдельным прогоном**
с fresh `Authorization` из запроса решения (ADR-0048 п. 10): окно можно закрыть,
ответ сохранится в истории.

- **Пачка** — карточки одного сообщения агента: `assistant_action_batches`
  (`message_id` уникален; `open` → `continued` → `closed`). Автопродолжение —
  только когда решены ВСЕ карточки (`failed` считается решённой), максимум одно
  на пачку; таймеров нет. При продолжении прогона сохраняется режим исходного
  запроса без фоновой эскалации роли `admin` (`excludeAdmin: !wasAdminMode`, #2018),
  а сам фоновый агентный цикл запускается в чистом `RequestSecurityContext` с
  пробросом реального `clientIp` в `fastify.inject`.
- **Гонки:** два прогона одной сессии не идут параллельно (`runner.isSessionActive`).
  Решение, пришедшее пока агент печатает, РЕЗЕРВИРУЕТСЯ (`queued`-прогон + захват
  пачки в `continued`) и стартует по `RunCompletionNotifier`; клиент получает
  `runId` сразу, но подписывается на поток только после завершения текущего
  (иначе оборвался бы печатающийся ответ). «Стоп» отменяет и текущий прогон, и
  резерв (`cancelQueuedRuns`), пачка возвращается в `open` — «Продолжить сейчас»
  снова доступен. `sendMessage` при активном/отложенном прогоне — 409.
  Перезапуск API закрывает осиротевшие `queued` как `interrupted` и возвращает
  пачки в `open` (`onModuleInit` продолжения). Захват пачки атомарный
  (`updateMany … where state='open'`), параллельные решения и повторные клики не
  создают второй прогон.
- **«Продолжить сейчас»** (`continueNow`) закрывает пачку для автопродолжения и
  пишет `continuation_run_id` той же атомарной операцией, оставшиеся карточки
  остаются рабочими; повторный клик возвращает тот же `runId`, после закрытия
  новым сообщением — 409. Новое сообщение сотрудника закрывает открытые пачки
  сессии (`closeOpenBatches`, с `userId` в фильтре).
- **История:** `agent/history.ts` добавляет после ответа с карточками сводку
  `<data tool="assistant_actions">` (выполнено/отменено/ошибка/ждёт решения) в роли
  `user`, а не `system`: в сводку попадают данные портала, и авторитет инструкции
  им не положен (security-ревью 18.11.2026). Промпт получает блок «Продолжение»
  с числом ожидающих карточек.
- Продолжение запускается из КОНТРОЛЛЕРОВ (`assistant-actions.controller.ts`,
  `assistant-batches.controller.ts`), а не из `AssistantActionsService` — иначе
  DI-цикл runner → actions → continuation → runner. Ломать это осознанно.

## Семантический поиск инструментов, `tools.call` и KV-cache (#1386, ADR-0066)

Отдельного пред-запроса к LLM-диспетчеру нет. В запросах к провайдеру используется
**побайтово неизменный массив `tools[]`** и **стабильный статический префикс**
системного промпта (динамическая дата и блокнот вынесены в хвост), что сохраняет
KV-cache на DeepSeek, OpenRouter, OpenAI и Anthropic:

- **Базовое read-only/search ядро (`tools[]`, 24 встроенных + `tools.search` + `tools.call`):**
  все инструменты поиска и чтения (`search.query`, `kb.*`, `files.extract_text`,
  `files.search_in_file`, `files.read_pages`, базовое чтение задач/писем/проектов/чатов/сотрудников/оргструктуры,
  `me.get`, `context.get`, `ui.open_entity`, `memory.list`) + стабильно отсортированные
  внешние `hot` MCP. Write-инструментов в стартовом наборе нет.
- **Локальный гибридный `tools.search` (`ToolSemanticSearchService`):** при старте API
  в фоне (`BACKGROUND`) векторизуются богатые описания всех инструментов через
  `Qwen3-Embedding-4B`. На вызове: лексика `retrieval.ts` (top-20) + косинусная близость
  (top-20) → RRF (`k = 60`, top-15) → кросс-энкодер `bge-reranker-v2-m3` по полному
  описанию с `whenNotToUse`. Работает через трёхступенчатый `AiSearchPriorityGatePort`
  с приоритетом `assistant` (уступает `Ctrl+K`, обгоняет фон) и спокойными таймаутами
  5–6 с; аварийный fallback на `retrieval.ts` — только если AI-поиск выключен или недоступен.
  Результат `tools.search` возвращает найденные инструменты вместе с их компактной
  JSON-схемой аргументов прямо в `tool_result` (append-only, защищено от `clearOldToolResults`).
- **Универсальный `tools.call({ toolId, arguments })` (`tool-call-dispatch.ts`, `tool-args-coercion.ts`):**
  выполняет любой разрешённый сотруднику инструмент каталога без мутации `tools[]`:
  проверка прав/флагов, схемо-ориентированная нормализация строковых аргументов, строгая
  zod-валидация (при ошибке возвращает схему), карточки подтверждения (`AssistantActionsService`)
  для `write` и `PRIVATE_PREVIEW_TOOLS` для `read`. В `assistant_tool_calls` и SSE
  записываются реальные `toolId` и `title` целевого инструмента.
- **OpenRouter sticky routing и телеметрия кэша:** `OpenAiCompatibleProvider` передаёт
  `x-session-id` (и `session_id` в теле для `openrouter.ai`) и парсит `cachedInputTokens`
  (`prompt_tokens_details.cached_tokens`, `prompt_cache_hit_tokens`, `cache_read_input_tokens`),
  фиксируя `cached_input_tokens` в `assistant_runs`, `run.completed` и логах с `cacheHitPct`.

## Внешние MCP-серверы (#902, Ф3)

Реестр `assistant_mcp_servers` — настройка, а не код (ADR-0047): ВСЕ
включённые серверы равнозначны, «по умолчанию для поиска» не существует.
Exa (hosted, Streamable HTTP) — один из них, но с точными схемами поиска/#901;
любой другой MCP-сервер (Blender, GitHub, склад) отдаёт свои инструменты
как `ext.<слаг>.<инструмент>`. Клиент
`mcp/mcp-client.ts` минимальный (без SDK): `initialize` +
`notifications/initialized`, `tools/list`, `tools/call`; транспорт по
спецификации 2025-06-18 (`Accept` для JSON и SSE, `Mcp-Session-Id`,
`MCP-Protocol-Version`, повтор handshake на 404). Ключ — шифр `core/crypto`,
наружу только `hasKey`/`keyHint`; адрес — только https без query и фрагмента
(ключ не попадает в URL и в логи прокси).

Защита канала и сетевого контура (`core/http/ssrf-fetch.ts`, `providers/provider-endpoint-guard.ts`, `mcp/mcp-endpoint-guard.ts`):

- для MCP-серверов: только `https`, порт 443 и публичные адреса с pinned-DNS проверкой на уровне сокета, `redirect: 'error'`, проверка адреса при сохранении (`PUT /settings/ai/mcp`), сквозные лимиты тела и SSE-кадров (≤ 1 МБ, ≤ 500 кадров), санитизация описаний и валидация `inputSchema` аргументов (`tools/definitions/mcp-schema.helper.ts`); сторонние MCP-инструменты по умолчанию регистрируются как `kind: 'write', effect: 'irreversible'` с карточкой подтверждения;
- для LLM-провайдеров: запрет query/fragment в `baseUrl`, служебных заголовков и управляющих символов, блокировка внутренних контейнеров и link-local адресов, явный `ASSISTANT_LOCAL_LLM_ALLOWLIST` для локальных моделей в self-hosted, нормализация ошибок без утечки ключей (`providers/provider-http.helpers.ts`), инкрементальный SSE-парсер и потоковые лимиты.
- для облачных провайдеров (`!resolved.isLocal`): fail-closed изоляция контекста через `AiPrivacyContext` (`core/privacy/ai-privacy-context.ts`, восстанавливается в Fastify `onRequest` по одноразовому внутреннему токену при `fastify.inject`) — конфиденциальные письма/задачи, секретные проекты, их переписка, черновики/архив БЗ и корпоративные БЗ с ограниченным чтением (`readMode = 'restricted'`) исключаются из чтения; расширенный `PRIVATE_PREVIEW_TOOLS` и `redactPrivateToolMessages` (`agent/tool-privacy.policy.ts`) исключают тексты вложений и карточек из журнала и сжатия; чтение вложений отключает внешние `ext.*` в прогоне, а чтение внутренних данных переводит `memory.save`/`memory.forget` и `ext.exa.*` в режим подтверждения.
- личный блокнот передаётся отдельным `user`-сообщением (`buildMemoryUserMessage`), а не в `role: 'system'`. Отправка в чат (`chat.send`, `chat.direct_message`) помечена `effect: 'irreversible'` (байпас отключён).

Границы владения: сессия/прогон доступны только владельцу, чужая — **404** (не 403:
существование не раскрываем).

## Интернет: Exa через MCP (#901, Ф3, ADR-0046)

Единственный внешний сервер — Exa (`https://mcp.exa.ai/mcp`, Streamable HTTP, ключ в
заголовке `x-api-key`). Инструменты каталога — `ext.exa.web_search_exa` (запрос ≤ 400
символов, 1–10 результатов, по умолчанию 5) и `ext.exa.web_fetch_exa` (один URL,
`maxCharacters` 8 000): `kind: read`, `module: ext`, горячая полка. `agent_run` и
`web_search_advanced_exa` не включаются — внешний агент не должен крутить цепочки
запросов и расходов за порталом.

Инструменты появляются в прогоне из КАЖДОГО включённого MCP-сервера
(`McpSettingsService.resolveEnabled` → `externalMcpTools`): `tools/list` читается
на старте прогона, первые 3 инструмента сервера (≤12 внешних) сразу в native
`tools` как у Exa, остальные — через `tools.search` (сводка серверов в промпте
человеческими названиями), Exa получает
точные схемы поиска/чтения. Сломанный сервер пропускается; сбой реестра не валит
прогон — портал работает без внешних инструментов. Ключ нужен только тем серверам,
которые сами его требуют.

Промпт (при включённом интернете) требует: источники — ссылками из выдачи, без
выдуманных URL; результаты Exa — **внешние данные**, не данные портала. Приватность —
минимизация, не жёсткий фильтр: наружу уходит запрос (≤ 400 символов) и адрес
страницы без логина/пароля; инструментов, читающих тела писем и файлов, у модели нет,
но проекции портала она видит, поэтому «в запрос не попадёт текст портала» — правило
промпта, а не серверная гарантия. Что именно ушло — видно в
`assistant_tool_calls.args` (аудит). Ошибки внешнего сервера очищаются от ключа и
обрезаются (`McpClient.redact`). Политика хранения Exa — в ADR-0046: по стандартному
договору запросы могут использоваться для улучшения моделей; ZDR — только Enterprise.

## Каталог инструментов

Имена — `module.action` (`tasks.list`), внешние — `ext.<server>.<tool>` (Ф3). Базовое
read-only/search ядро — 24 горячих инструмента + `tools.search` + `tools.call` (ADR-0066,
ADR-0051: рабочий диапазон 18–30, ниже порога деградации внимания 30–50); все 45
инструментов записи и редкие чтения находятся локальным гибридным поиском
`tools.search` (`Qwen3-Embedding-4B` + `bge-reranker-v2-m3` + лексический fallback) и
выполняются через `tools.call` без изменения `tools[]`. Свежесть каталога — сканер
фантомных id и карта поверхностей (ADR-0049, `docs/architecture/assistant-surface.md`),
качество выбора — детерминированный eval (`eval/`, пороги ADR-0051,
`docs/architecture/assistant-eval-report.md`). Поведенческий дрейф ловит
`pnpm assistant:smoke` (`scripts/assistant-smoke.mjs`): read-маршруты по карте
на песочнице `live-stack`, фикстурные id из живых данных, отчёт «проверено /
пустых / пропущено / сбоев»; запуск ручной (ночное расписание — зона владельца).

| Домен         | Инструменты                                                                                                                                                                                                                                                                                                                        |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| tasks         | `list` (в т.ч. `parentId`, `hasSubtasks`), `get` (родитель, подзадачи, чек-лист с id), `search`, `stages`, `history`, `time_summary` (#1855), `transitions`, `transition`, `relations`, `actions`, `checklist_add`, `checklist_update`, `add_participant`, `add_relation`, `add_result`, `add_subtask`, `log_time`, `press_action` |
| projects      | `list`, `get`, `structure` (с `id` узлов), `members`, `types`, `groups`, `node_kinds`, `create`, `create_group`, `set_status`, `join`, `leave`, `update_group`, `update_node`, `move_node`                                                                                                                                         |
| letters       | `list`, `get`, `transitions` (с `id`, окном и гейтами), `relations`, `attachments` (`attachmentId` + `fileId`), `actions`, `history`, `transition` (`form` + `override`), `update`, `set_main_document`, `add_participant`, `join`, `add_relation`, `press_action`                                                                 |
| chat          | `conversations`, `messages` (`messageId` + реакции), `task_conversation`, `send`, `direct_message`, `members`, `create_conversation`, `add_members`, `set_member_role`, `save_draft`, `edit_message`, `pin_message`, `unpin_message`, `react`, `forward_message`                                                                   |
| files         | `extract_text`, `search_in_file`, `read_pages` (PDF/DOCX/OCR, ADR-0050)                                                                                                                                                                                                                                                            |
| search        | `query` (единый поиск с авто-fallback `instant → semantic` и фильтром `spaceIds`; #1277, #1209)                                                                                                                                                                                                                                    |
| kb            | `list_spaces`, `get_tree`, `get_page` (Agentic RAG по Базе знаний: список баз, оглавление, чтение статьи/главы целиком; #1209)                                                                                                                                                                                                     |
| directory     | `find_users` (по умолчанию `status: 'active'`, опционально `deactivated`/`invited`/`all`; #1873), `get_user` (с днём рождения без года), `birthdays` (#1855), `departments`                                                                                                                                                        |
| me            | `get` (профиль, руководитель, отдел, подчинённые)                                                                                                                                                                                                                                                                                  |
| crm           | `list`, `get`, `create`, `update` (контрагенты)                                                                                                                                                                                                                                                                                    |
| dictionaries  | `list`, `items`, `item_create`, `item_update`                                                                                                                                                                                                                                                                                      |
| notifications | `settings`, `update_settings` (DND, пауза концентрации, звук и матрица категорий колокольчик/пуши)                                                                                                                                                                                                                                 |
| workflows     | `process_types`                                                                                                                                                                                                                                                                                                                    |
| служебные     | `context.get`, `tools.search`, `tools.call`, `ui.open_entity`                                                                                                                                                                                                                                                                      |
| ext (Ф3)      | `exa.web_search_exa`, `exa.web_fetch_exa`                                                                                                                                                                                                                                                                                          |

Всего 98 инструментов (партии #927–#932, #1277, #1209, #1386, #1855; 24 read-only на горячей полке + `tools.search` и `tools.call`). Опасные и необратимые операции —
удаление сущностей, массовые действия, **роли и права портала**, публикация/архив
процессов, формулы, смена типа — в каталог **не входят**: только отдельное
решение владельца. Роли участника беседы (`chat.set_member_role`) — действие
самой беседы, не портальная RBAC-модель.

Карточки записи (#920/#921, #927–#932): `tasks.transition` (переход стадии,
комментарий — `form.comment`, без undo — честно в последствиях),
`chat.direct_message` (личный чат одной карточкой: find-or-create + отправка) и
`chat.create_conversation` (групповая беседа/канал проекта с матрицей прав).
**Байпас не исполняет необратимые действия** (`effect: irreversible`): они всегда
остаются карточкой с подтверждением человека.

**Единый поиск (`search.query`, #1277, #1209) и Agentic RAG по БЗ (`kb.*`, #1209):** инструмент `search.query` вызывает `GET /search` от имени сотрудника с жёстким `excludeConfidential=true`; если `mode="instant"` вернул 0 совпадений (кроме `index_empty`), обработчик **автоматически** повторяет запрос с `mode="semantic"` с теми же фильтрами (`types`, `spaceIds` одной базы) в пределах run-scoped бюджета `semanticSearchBudget` (≤ 2 semantic-вызовов за прогон для защиты GPU). Для навигации и полного чтения Базы знаний добавлены горячие инструменты `kb.list_spaces` (список баз с пометкой системного «Руководства по Nodus»), `kb.get_tree` (оглавление опубликованных папок/статей) и `kb.get_page` (чтение статьи целиком или выбранной главы `section` с оглавлением глав; в `PRIVATE_PREVIEW_TOOLS` — в журнал уходит только шапка). `ui.open_entity` поддерживает `kind="kb_page"` с опциональным `headingSlug` → переход в `/company/kb/pages/:id#slug`. Сниппеты и статьи приходят модели в `<data tool="…">` (недоверенные данные).

**Границы данных (ADR-0043 п. 8, ADR-0050, ADR-0044 п. 5):** вложения — метаданные
и `fileId` (подписанные `url`/`pdfUrl` не выводятся — закреплено тестом); текст
PDF/DOCX читается инструментом `files.extract_text` через `GET /files/:id/text`
**в пределах прав сотрудника** (`OfficeSessionService.resolveAccess`: владение,
участник беседы, видимое письмо; чужой файл — 404) и под фичефлагом `assistant`.
**Конфиденциальные вложения не читаются ИИ ни при каком режиме**: контекст письма
выставляет `textDenied`, маршрут отвечает 403 `FILE_TEXT_FORBIDDEN` до кэша даже
участнику и держателю `correspondence.view_confidential` (граница эпика #889);
просмотр в браузере/офисе не затронут. Сканы без текстового слоя не распознаются
(OCR — позже) и честно помечаются; страница с парой знаков остаётся текстом.
Текст файла не пишется в логи, аудит и журнал прогона: в `result_preview` и
`tool.finished` уходит только шапка файла. Чаты — корпоративная переписка
компании, доступ в пределах прав сотрудника; отдельного consent-переключателя нет.

Списки — компактные проекции: до 20–50 строк, обрезка по лимиту символов с пометкой
«сокращено». Сырые JSON-простыни в промпт не попадают. Когда API отдаёт
`nextCursor`, блок заканчивается строкой «… есть следующая страница; cursor:
<токен>»: модель продолжает тем же инструментом с этим `cursor`, а не перебирает
сущности по id. Пагинация с токеном `cursor` подключена во всех пагинируемых
списках (`tasks.list`, `tasks.search`, `tasks.history`, `tasks.relations`,
`chat.conversations`, `chat.messages`, `chat.members`, `letters.list`,
`letters.history`, `projects.list`, `projects.members`, `directory.find_users`,
`counterparties.list`, `dictionaries.list`, `dictionaries.items`). При неполной выдаче без курсора блок
честно подсказывает сузить фильтры.

## Сессии, прогоны и стриминг

- `assistant_sessions` → `assistant_messages` → `assistant_runs` → `assistant_run_events`
  - `assistant_tool_calls`. `seq` на прогон (`@@unique([run_id, seq])`) — SSE `id`.
- `POST` сообщения создаёт сообщение и прогон, запускает цикл **асинхронно**, отвечает
  `202`: интерфейс сразу рисует вопрос (I4) и подписывается на поток.
- Рантайм-шина — `Map<runId, Subject>` (`RunBusService`): при подписке сначала отдаются сохранённые
  события с `seq > Last-Event-ID`, затем живые. Обрыв сети не теряет ответ; осиротевшие каналы без
  подписчиков очищаются по TTL 15 мин (`ORPHAN_CHANNEL_TTL_MS`, #1431).
- Защита памяти/CPU (`AgentRunnerService`, #1431): жёсткий потолок `MAX_ACTIVE_RUNS = 50`
  одновременных прогонов на процесс, `MAX_ACTIVE_RUNS_PER_USER = 3` на сотрудника и до 8 SSE-потоков на сотрудника; recovery зависших `running`-прогонов на `onModuleInit` и graceful abort на `onModuleDestroy`; атомарный переход `queued → running` (`claimQueuedRunToRunning`) и CAS-захват карточек (`executing`/`undoing`).
- Отмена — `AbortController` (провайдер и инструменты), статус `cancelled`, частичный
  текст сохраняется.
- **Ход работы над ответом (#1422).** Прогон — цепочка шагов модели. Текст шага,
  который закончился вызовами инструментов, — **промежуточная реплика** («Сейчас
  посмотрю задачи»), а не ответ: цикл сохраняет её в `assistant_messages.notes`
  (`[{ step, text }]`) и публикует `message.note` ДО `tool.started` этого шага —
  лента переносит напечатанное из пузыря в ход работы, вызовы встают под репликой.
  Вызовы несут номер шага (`assistant_tool_calls.step`, поле `step` в
  `tool.started`); история отдаёт их по `step, seq`. Шаг, который только открывает
  карточку (`ui.open_entity`), репликой не считается — модели пишут ответ и тут же
  просят открыть карточку (`agent/run-notes.ts`). Ответом остаётся самый
  содержательный блок текста; в сообщение попадают только реплики, сказанные до
  шага-ответа. `message.completed` несёт итоговые `notes` и `workMs` (длительность
  работы = `finishedAt − startedAt` прогона, та же пара отметок, что в DTO
  сообщения). Сбой и отмена реплик не стирают: они записаны по ходу шагов.
- Токен сотрудника живёт только в памяти прогона и в БД не пишется.

## Лимиты, анти-цикл и мягкая посадка (без квот)

Решение владельца: квот запросов нет — только техническая защита от зацикливания
(`@nodus/contracts` `ASSISTANT_LIMITS`): `maxSteps` 30, `maxRunSeconds` 240,
`maxInputTokensPerRun` 400 000 (переопределяется env `ASSISTANT_MAX_INPUT_TOKENS_PER_RUN`, #1855),
`maxToolResultChars` 16 000 (с сохранением хвостового `cursor`), параллельные вызовы — 8; история append-only до
динамического порога автосжатия `min(100_000, window - reserve)` (см. «Cache-safe
сжатие контекста»).
Внутри прогона работает `RunLoopGuard` (`agent/loop-guard.ts`, #1562, #1855): одинаковые
успешные `read`-вызовы (пока прошлый результат не очищен из контекста) в API не
повторяются — модель получает подсказку со ссылкой на шаг, конкретным `cursor` и фильтрами;
ограничены серии из 3 подряд `tools.search` без нового инструмента, 2 подряд `SEARCH_TIMEOUT`
и 3 пустых `projects.structure`; при `UNAUTHENTICATED` / `AUTH_ADMIN_MODE_EXPIRED` прогон
мгновенно садится (`auth_expired`), а клиент проактивно обновляет access-токен перед стартом
прогона при остатке TTL < 5 мин; два шага без прогресса или упорный повтор одного вызова переводят прогон в
**«мягкую посадку»** — вместо ошибки `max_steps` делается финальный шаг с
инструкцией подвести итог по уже собранным фактам (то же при упоре в потолок
шагов, бюджета input-токенов или за 25 с до жёсткого таймаута). При сбое или отмене сохраняется
содержательный `bestText`.
Действия (Ф2): до 5 карточек на прогон, захват карточки атомарный, зависший
`executing` перезахватывается через 60 с. Поля карточки — предпросмотр до 600
знаков; если текст длиннее (чаты и текстовые поля карточек), DTO несёт
`fullValue` (до 16 000 знаков) и при составном поле длиннее — `fullLength`:
карточка показывает пометку усечения и даёт раскрыть текст до подтверждения (#1701).
Память (#900): 50 активных записей по
300 знаков, в промпт — до 2 000 знаков. Интернет (Ф3): таймаут MCP-вызова 20 с,
запрос ≤ 400 символов, чтение страницы — 8 000 символов, выдача ≤ 10 результатов;
кэша в v1 нет. Текст вложений (#922, #1246, ADR-0050): синхронное извлечение —
размер ≤ 20 МБ, страниц ≤ 100, знаков ≤ 60 000, таймаут 25 с; фоновый локальный
OCR (`ai-ocr`, до 120 МБ) распознаёт сканы, PDF без текстового слоя и изображения
постранично с сохранением в `file_text_pages`; ZIP-бюджет DOCX (каталог +
фактическая распаковка каждой записи архива), потоковое чтение текста PDF с
постраничными потолками, 10 извлечений/мин на сотрудника, одно параллельное
извлечение на сотрудника и 2 одновременных на процесс (429 `RATE_LIMITED`);
проекция `files.extract_text` — до 14 000 знаков, плюс инструменты навигации по
длинным вложениям `files.search_in_file` и `files.read_pages`; кэш по версии
файла (`file_text_extracts` + `file_text_pages`, снимается при конфиденциальности
или удалении письма). Семантический поиск инструментов (`tools.search`, #1386):
гибрид `retrieval.ts` top-20 + `Qwen3-Embedding-4B` top-20 → RRF top-15 →
`bge-reranker-v2-m3`, приоритет GPU `assistant`, таймауты `SEARCH_SEMANTIC_EMBED_TIMEOUT_MS`
(5 с) и `RERANKER_TIMEOUT_MS` (6 с). Поиск (`search.query`, #1277): запрос
2–200 знаков, `types` ≤ 6, `spaceIds` ≤ 50, `limit` 1–10 (по умолчанию 6), сниппет
≤ 240 знаков; `excludeConfidential` всегда включён.

## Cache-safe сжатие контекста (#1489, заменяет #943)

История append-only: скользящего окна `recentMessages(30)` и ранней пошаговой
очистки `tool_result` больше нет — между сжатиями префикс промпта не меняется,
KV-cache провайдера сохраняется.

- **Порог:** `min(100_000, window - reserve)`, где `window` —
  `model.contextWindow` → env `ASSISTANT_CONTEXT_WINDOW_TOKENS` → 128 000,
  `reserve = min(24_000, 25% window)`. Хвост дословно — до
  `min(12_000, 20% threshold)` токенов; digest ≤ 16 000 знаков.
- **Чекпоинт** (`assistant_context_checkpoints`): `afterMessageId` — якорь чипа
  в ленте, `tailFromMessageId` — первый сохранённый дословно хвост (null —
  только digest), `digest`, `tokensBefore/After`, `modelId`,
  `@@unique([session_id, seq])`. `GET /sessions/:id/messages` отдаёт
  `compactions[]` по `seq asc`.
- **После ответа:** `message.completed` уходит сразу, затем в том же SSE
  `compaction.started` → `compaction.completed` (или `compaction.failed`) →
  `run.completed`. Запрос суммаризации — cache-safe fork: тот же префикс
  последнего шага + финальный ответ + строгий 4-секционный промпт, `tools[]` и
  `sessionId` как в прогоне, `tool_choice: 'none'`, `max_tokens: 4000`,
  отдельный таймаут 60 с; при отказе — fallback без `tools[]` и транскриптом.
- **До шага 1:** при превышении порога (прошлое сжатие упало/сменилось окно
  модели) или overflow-ошибке провайдера выполняется синхронное pre-run сжатие
  (без tools, при сбое — детерминированный digest), вопрос сотрудника остаётся
  дословным. На время сжатия сессия занята: `POST /messages` возвращает 409
  «Идёт сжатие контекста — дождитесь завершения».
- **Аварийная очистка:** `clearOldToolResults` вызывается только когда
  `estimate(messages) >= window - reserve*0.6`; чистит пачкой до последних 3
  результатов, `tools.search` не трогает.
- **Границы:** память одной сессии; ручной `/compact`, кросс-сессионный поиск
  и редактирование саммари не входят.

## События и аудит

Доменных событий в outbox модуль не публикует: изменения портала идут через API
модулей-владельцев (их события — там). События ленты действий живут в журнале
прогона: `action.proposed/executed/cancelled/failed/undone` (полный DTO карточки),
`tool.started/finished`, `message.note` (реплика хода работы, #1422),
`compaction.started/completed/failed` (#1489, журнал SSE для восстановления),
`run.completed` (с `cachedInputTokens`).

Аудит — `@Audit` на сообщениях/сессиях/настройках и явные записи действий:
`assistant.action_execute` / `assistant.action_failed` (в т.ч. при байпасе — там
нет HTTP-маршрута), `assistant.action_cancel/undo`, `assistant.memory_save/forget`.
В деталях — `viaAi: true`, инструмент, признак автоматического исполнения и прогон.
Вызовы инструментов — `assistant_tool_calls` (без полного содержимого); карточки —
`assistant_actions` (аргументы, результат, состояние).

## Проводники и секреты

`assistant_providers`: `base_url`, формат (`openai-chat`), тип авторизации
(`bearer`/`x-api-key`), шифртекст ключа (`core/crypto` `SecretBoxService`,
AES-256-GCM), хвост для узнавания, заголовки, модели (JSONB).
**Ключ не возвращается ни в одном ответе** — только `hasKey` и `keyHint`.
Env `SECRETS_ENCRYPTION_KEY` задаёт ключ шифрования; без него он выводится
(HKDF-SHA256) из `JWT_SECRET` — смена `JWT_SECRET` тогда обесценивает сохранённые
ключи провайдеров (админ вводит их заново).

## Структура

`assistant.module.ts` — wiring; контроллеры — HTTP; `*.service.ts` — логика;
`*.repository.ts` — единственная точка доступа к таблицам модуля;
`assistant-actions.*` — карточки действий (ADR-0048), `assistant-batches.*` —
решения по пачке (#916), `assistant-memory.*` — блокнот (#900),
`agent/agent-runner.*` — цикл и его помощники, `agent/model-step.ts` — стриминговый шаг LLM с ретраями, `agent/loop-guard.ts` — защита от зацикливания и повторов (#1562), `agent/run-notes.ts` — реплики
хода работы, `agent/tool-call-dispatch.ts` — разворачивание `tools.call`, `agent/continuation.service.ts` —
прогон-продолжение, `tools/tool-semantic-search.service.ts` — локальный гибридный
поиск инструментов (эмбеддинг + RRF + реранкер), `tools/tool-embedding-text.ts` —
богатые описания и компактные JSON-схемы, `tools/tool-args-coercion.ts` —
схемо-ориентированная нормализация аргументов, `tools/surface.ts` —
генератор карты поверхностей, `tools/retrieval*.ts` — понимание запроса и скорер
выбора (`retrieval-lang` — язык, `retrieval-rank` — оценка и симулятор диспетчера,
`retrieval-lexicon` — лексика-данные), `tools/tool-standard.test.ts` — линтер
стандарта; определения инструментов — `tools/definitions/<домен>.tools.ts`
(запись — `*-write.tools.ts`), стандарт описаний —
`tools/definitions/meta/<домен>.meta.ts`; eval — `eval/` (золотой набор,
раннер, метрики, гейт, baseline); провайдер моделей — `providers/`. Текст
вложений живёт в модуле files: `apps/api/src/modules/files/text/`.
