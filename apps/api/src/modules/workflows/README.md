# Модуль workflows (API) — «Процессы»

Единый движок маршрутов компании (ADR-0024, эпик #377): типы процессов, маршруты (стадии, переходы, правила), редактор и публикация версиями (ADR-0021), холст (ADR-0022), системный каталог «засев один раз», фоновый перенос сущностей публикации. **Ядро платформы** — фичефлага нет (I10).

Читать: перед работой с процессами, типами, маршрутами, переходами и публикацией; перед подключением новой сущности (письма — модуль `correspondence`) к движку.

## Что здесь живёт

- `process_types` — типы процессов: категория `task | letter` (неизменяема), направление письма, значок/цвет/описание, `creatable`, системность, порядок, архивация, `customized_at` + `catalog_revision` («засев один раз»). Третья категория движка — **`project`** (#856): маршруты типов проектов привязаны напрямую через `ProjectType.workflowId` → `Workflow(kind = 'project')` без отдельных записей `process_types`/`workflow_scheme_entries`, а управление маршрутами/правилами проектов проверяет `project.setup_manage`.
- `workflows` (`kind: task | letter | project`), `workflow_stages` (включая `result_issued` и `read_only_fields` — поля «только чтение» на статусе, #557), `workflow_transitions`, `workflow_actions`, `workflow_schemes`, `workflow_scheme_entries` — маршрут типа: стадии-колонки, кнопки-переходы, действия без смены статуса (#633) с закрытым реестром правил (`conditions` / `validators` / `steps`), **условные ветки старта (`workflows.start_branches`, #1808)**, версия публикации, раскладка холста. Шаги живут в одном месте — `rules.steps` (#634): отдельной колонки `postFunctions` больше нет (миграция `20261204100000_workflow_steps_one_place`).
- `transition_records` — общий журнал переходов (схема ADR-0024 п.4, создан пустым в #428; пишет движок в #380).
- `task_templates` — шаблоны задач у типа (#436): название, формулы названия и описания создаваемой задачи, поля, исполнитель, срок и порядок показа. Раздел «Шаблоны» настройки типа задачи; читают шаги «Создать задачи по шаблону», удаление — архив (на шаблон ссылаются кнопки и ветки схем).
- **Остаток до #439:** личная доска «Мой план» снята в #438, но строки `workflows.kind = personal` и их стадии сохраняются в БД до drop-миграции #439. Движок «Процессов» их не читает и не пишет; редактор отдаёт на них 404.

## Движок и адаптеры сущностей

Движок не знает ни таблиц сущностей, ни их прав и ролей. Модуль-владелец сущности регистрирует **адаптер** (порт `core/ports/workflow-entity.port.ts`, паттерн contributors ADR-0012):

| Метод                                             | Что делает                                                                                                                  |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `lock(tx, id)`                                    | блокировка строки сущности на транзакцию (сериализация переходов)                                                           |
| `subject(tx, id, actor)`                          | роли актора, флаги «проходит условия всегда» / «может обходить гейты» / «пустые условия = может», факты гейтов и `route_if` |
| `transitionGateReasons?(tx, id, transition, ...)` | дополнительные доменные гейты перехода (например, веха схемы проекта), вызываемые движком строго после `canShow`/`matches`  |
| `applyStage(tx, id, target, actorId, meta)`       | применение смены стадии **в транзакции вызывающего** (события, денормализации, проекции — забота владельца)                 |
| `countByStages(stageIds, tx?)`                    | счётчики для диалога публикации и меты списка типов                                                                         |
| `migrateStage(from, to)`                          | фоновый перенос сущностей архивированной стадии (своя транзакция на сущность, пачки)                                        |
| `restateStage(stageId, state)`                    | пересчёт сущностей после смены системной группы стадии                                                                      |

**Регистрация** — `DiscoveryService` при bootstrap по статическому маркеру `static readonly workflowCategory` (тот же приём, что `eventType` у обработчиков событий). Почему не @Global-токен как `FILE_ACCESS_CONTRIBUTORS`: токен не складывается из двух модулей, а адаптеру нужны доменные провайдеры своего модуля. Канон ADR-0024 сохраняется: интерфейс в `core/ports`, реализация у владельца данных. Две категории с одним адаптером — ошибка сборки графа.

Три адаптера: `tasks/workflow/task-workflow.adapter.ts` (категория `task`), `correspondence/workflow/letter-workflow.adapter.ts` (категория `letter`, #55) и `projects/workflow/project-workflow.adapter.ts` (категория `project`, #856). Новый владелец сущности подключается тем же портом. Для создания/копирования проектных маршрутов и каталога стадий открыт порт `PROJECT_WORKFLOW_BRIDGE`.

## Порты для владельцев (ADR-0012)

`WORKFLOW_FIELD_USAGE_READER` (#431, ревизия #631, #1808) — «где атрибут используется»: ищет ключ `cf.<id>` в опубликованных документах маршрутов (окно, `fields_required`, условие решающего `decider_in`, условия и формы условных веток старта `startBranches`) и в формах создания — включая непубликуемые черновики (`draft: true`); `ProcessTypeFormCleanerProvider` при удалении атрибута чистит его слоты также из форм веток старта. Окно удаления показывает последствия, но удаление и снятие привязки больше не блокирует (О3 #631); сам таблицы процессов модуль атрибутов не читает.

`workflows-ports.module.ts` — единственная допустимая форма межмодульного импорта; доменные сервисы наружу не экспортируются.

- **`WORKFLOW_ENGINE`** (`ports/workflow-engine.port.ts`): `available(tx, id, category, actor)`, `execute(tx, id, category, actor, choice, opts)` и `awaiting(tx, id, category)` — **в транзакции вызывающего**. Порядок `execute` ведёт движок: замок → субъект → условия «кто» → гейты → обход (флаг адаптера + причина) → применение адаптером. `awaiting` (`workflow/engine/awaiting-roles.ts` — `awaitingOf`, #463/#438) вычисляет держателей «Моих действий» / «требует моего действия»: переходы текущего статуса и «из любого» с `intent='action'` (кроме коллективных сборов), действия без смены статуса с `intent='action'`, условия `role_in` (`adapter.peopleOfRoles`) и `decider_in` (`adapter.decidersOf`), пустое условие «кто» при `adapter.defaultActionRole` (для задач `'assignee'`), а также ожидающих отметки сбора (`adapter.pressWaiting`); условия `permission` и `press_participant` держателя не дают. Чужие таблицы движок не пишет.
- **`PROCESS_CATALOG_READER`** (`ports/process-catalog-reader.port.ts`): `resolveType` (категория/архив/скрытость/**доступ с актором** — #432), `typeById`, `typeRefs(ids, { live })`, `liveStages`, `stagesByIds`, `findLiveStage`, `stagesCatalog({ typeId?, category, viewerId? })` (при заданном `typeId` дополняет каждую стадию полями `bulkDirectFromStageIds` и `bulkFormOnlyFromStageIds` через `stage-bulk-transitions.helper.ts` и кэш по `workflowId` в `StageCatalogCache` с лёгким чтением переходов `findTransitionsForBulk` без `workflow_actions`, #1970) и `liveStageFlags(category)` (батчевое чтение `findStagesOfWorkflows` + 30-секундный `StageCatalogCache` с epoch-защитой, #1431), **`taskVisibilityScope(userId, tx?)`** (#437, #1961 — наборы `restrictedTypeIds` и `allowedRestrictedTypeIds`; полный доступ к `restricted`-типам получают системный админ, пользовательские роли с парой `task.view_all + task.manage_any` и выбранные роли типа), **`archivedVisibleTaskTypeIds(userId)`** (#1714 — доступные пользователю архивные типы задач для фильтров и дашбордов без прямого доступа к `process_types`), **`nonPublicTaskTypeIds()`**, **`isTypeVisibleFor(typeId, userId)`**, **`taskTypeIdsByStageIds(stageIds)`** (#469 — fail-closed проверка показателей `folder_tasks` и предиката `stage_is`), **`canUseTaskTypeInScheme`** и **`workflowButtonsOf`** (#38) — гидратация DTO, каталог стадий и проверка доступа к типу.
- **`PROJECT_WORKFLOW_BRIDGE`** (`ports/project-workflow-bridge.port.ts`, #856, #38): создание и копирование маршрута проекта (`ownerId = projectId`, `sourceStageId` на стадиях для фильтров списка), редактор маршрута идущего проекта с защитой пройденных стадий, проверкой прав без `workflow.manage` и оптимистичной проверкой/инкрементом версии (`bumpProjectInstanceWorkflowVersion`), журнал сработавших связей схемы (`workflow_rule_runs`).
- **`ROLE_MEMBERSHIP_READER`** (`core/ports/role-membership.port.ts`, ADR-0034) — эффективные роли с кодом (`effectiveRoles`), по ним считается доступ к типу (с учётом активного «Режима администратора», #2018); привязан в `WorkflowsPortsModule`, чтобы порт каталога не зависел от HTTP-модуля auth.
- **`WORKFLOW_PRESS`** (`press/workflow-press.port.ts`, #463, #2018) — цикл сбора отметок и батчевый метод `openRoundsAwaitingBatch` для построения сводки ожидающих `TaskAwaitingSummary` без N+1.

## API (`/api/v1/workflows`)

| Метод и путь                                 | Право             | Что                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /workflows/types?archived=&category=`   | любой вошедший    | Типы процессов: `category`, `direction`, `workflowId`, **`config`, `creationForm`, `startBranches` (публичная проекция с маскировкой пресетов в вариантах формы, #1808), `viewer`**; без `workflow.manage` — только видимые (#432), а пресеты формы и `config.defaultTabs` (#637) маскируются (карточки получают отфильтрованные вкладки из `GET /tasks/:id` и `GET /letters/:id`)                                                                                                                                                                    |
| `POST /workflows/types/:id/resolve-creation` | любой вошедший    | Подбор эффективной ветки старта и формы создания до открытия окна (#1808): `ResolveCreationService` оценивает `startBranches` (`match_first`, только pre-open условия без `self`) в контексте актора, `projectId`, `nodeId`, `parentId`, возвращает `{ branchId, branchName, targetStageId, form }` (пресеты маскируются без `workflow.manage`); проверяет доступ к типу и проектному месту без оракула секретности                                                                                                                                   |
| `POST /workflows/types`                      | `workflow.manage` | Тип + маршрут-основа (копия того же вида или простой); тип рождается скрытым, код — `custom-<hex>`                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `PATCH /workflows/types/:id`                 | `workflow.manage` | Свойства типа; ставит `customizedAt` (каталог не трогает); ответ — DTO типа. «Стандартный»: `creatable:false` — `409 PROCESS_TYPE_SYSTEM_LOCKED` (#432)                                                                                                                                                                                                                                                                                                                                                                                               |
| `PATCH /workflows/types/:id/config`          | `workflow.manage` | Настройки типа (#432, #437, #637): `card` (скрытые блоки, подписи ролей), `access` (кто видит / кто создаёт, а также `taskVisibility: 'project' \| 'restricted'` + `taskVisibilityRoles`), `creation` (где создаётся, #665) и `defaultTabs` (закреплённые вкладки карточки по умолчанию, валидация совместимости источников и рамок 422) — разделы заменяются ЦЕЛИКОМ, сохраняются сразу, публикации не требуют; событие `workflow.type_updated {fields: ['config.card'…]}`. У системных писем правятся `creation` и `defaultTabs` без `customizedAt` |
| `POST /workflows/types/:id/archive\|restore` | `workflow.manage` | Архив/возврат; системный — `409 PROCESS_TYPE_SYSTEM_LOCKED`, имя уникально среди живых (`409 PROCESS_TYPE_NAME_TAKEN`)                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `GET /workflows/types/:typeId/templates`     | `workflow.manage` | Шаблоны задач типа (#436) по `sortOrder`; `?archived=include` — вместе с архивом. Тип-владелец — только живой тип задачи (иначе 404)                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `POST /workflows/types/:typeId/templates`    | `workflow.manage` | Новый шаблон (`createTaskTemplateBodySchema`), порядок считает сервер; ответ — `TaskTemplate`                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `PATCH /workflows/templates/:id`             | `workflow.manage` | Поля шаблона (`updateTaskTemplateBodySchema`, переданные заменяются); `POST …/archive\|restore` — архив вместо удаления                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `GET /workflows/:id`                         | любой вошедший    | Документ маршрута + версия + счётчики сущностей по статусам                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `GET /workflows/stage-names`                 | `workflow.manage` | Имена статусов для подсказок: системный каталог (`code`) + опубликованные маршруты; `routes` — число маршрутов; warning-и имён — только по опубликованным (#430)                                                                                                                                                                                                                                                                                                                                                                                      |
| `POST /workflows/:id/publish`                | `workflow.manage` | Публикация: `SELECT … FOR UPDATE` → сверка `baseVersion` (`409 WORKFLOW_VERSION_CONFLICT`) → `checkWorkflowDocument` (`422 WORKFLOW_INVALID`) → серверные проверки → план → применение (удаление = архивация) → `version++` + событие `workflow.published`                                                                                                                                                                                                                                                                                            |
| `PUT /workflows/:id/layout`                  | `workflow.manage` | Расстановка холста без новой версии (слияние по элементам, только живые id), событие `workflow.layout_changed`                                                                                                                                                                                                                                                                                                                                                                                                                                        |

Мутации — `Idempotency-Key` (ADR-0005) + аудит (`workflow.*`). Чтение схем — решение владельца: типы и маршруты видят все вошедшие.

## Форма создания и условные ветки старта (#432, #1808)

`Workflow.creation` — раздел документа маршрута: `{ fields: [{ key, label, required, preset, minDate? }], chips: ['checklist'|'planned'|'files'] }`, `null` — форма по умолчанию категории (описание, ответственный, срок, проект + чипы). Слоты дат (`deadline` и кастомные поля типа `date`) могут нести `minDate: 'today'` (`creationFieldSlotSchema.minDate`, #437) — правило «Не раньше сегодня» проверяется при создании задачи в поясе компании (`minDateAllowed`, `checkCreationForm`).

**Условные ветки старта (`workflows.start_branches`, #1808):** только для категории `task` (максимум 10 веток). Каждая ветка содержит `{ id, name, toStageId, condition, formMode: 'shared' | 'custom', form }` и хранится в JSONB-колонке `workflows.start_branches` вместе с раскладкой рёбер в `layout.start` / `layout.startBranches`. Порядок веток задаёт приоритет `match_first`. Ветка может вести в **любой живой статус** маршрута, включая `done` («На утверждении») и `closed` («Итог»). Своя форма создания (`formMode: 'custom'`) разрешена только если условие ветки не ссылается на поля самой заявки (`isPreOpenBranchCondition`) — иначе публикация блокируется ошибкой `start_branch_custom_form_uses_self`. Публикация проверяет все ветки (`checkStartBranches`, живой `toStageId`, корректность формул условий с `allowCurrentUser: true`, валидацию `checkCreationForm` для каждой своей формы, архивацию/перенос при удалении целевой стадии), копия типа переносит ветки с ремаппингом `toStageId`, а удаление атрибута чистит слоты и из форм веток. Подбор формы до открытия окна выполняет `POST /workflows/types/:id/resolve-creation` (`ResolveCreationService`, пресеты маскируются без `workflow.manage`).

Публикуется версией вместе со стадиями и кнопками: правка только формы или веток старта поднимает версию, переносов нет. Проверки — `checkCreationForm` (contracts, общая грамматика с вебом) с фактами: привязанные к типу атрибуты (`customFieldFactsOf` с `typeId`), определения области, живые сотрудники и живой/допустимый по `creationScope` проект в пресетах (`creation-facts.ts`, #1390). Копия типа переносит и форму, и привязки атрибутов основы — иначе окна скопированного маршрута стали бы невалидными.

## Публикация и фоновый перенос

`POST /workflows/:id/publish` одной транзакцией считает план (`editor/publish-planner.ts`), применяет (`editor/publish.repository.ts`) и эмитит `workflow.published` с `category`, `moves` и `restates`. Для архивированных стадий в `workflow_stages.migrated_to_stage_id` сохраняется целевая стадия переноса, а при наличии активных записей на удаляемых стадиях ответ `422 WORKFLOW_MIGRATION_REQUIRED` отдаёт `count` и `requiredMigrationIds`. Системные коды стадий писем (`new`, `draft`, `on_registration`, `on_resolution`, `ready_to_send`, `sending`, `awaiting_close`, `sent`, `not_registered`) защищены серверной проверкой от архивации и несовместимой смены `systemState`/`outcome`. Outbox-обработчик `events/workflow-published.handler.ts` ставит BullMQ-задание **`workflows-sync`** (jobId `<workflowId>__v<version>`, attempts 8 + backoff). Задание следует по цепочке `migrated_to_stage_id` до живой стадии, сверяет актуальный `systemState` из БД и отдаёт адаптеру `migrateStage` / `restateStage` — пачки и транзакции внутри владельца. Идемпотентно: повтор ничего не находит. Массовые пересчёты открытых раундов сбора отметок при публикации и деактивации пользователя выполняются фоновой BullMQ-очередью **`workflows-press-sync`** (`press/press-maintenance.job.ts`).

## Системный каталог

`catalog/system-catalog.ts` (+ `system-catalog-quick.ts`, `system-catalog-kit.ts`, `system-catalog-kit-rules.ts`, `system-catalog-kit-folder.ts`, `system-catalog-kit-ids.ts`, `system-catalog-letters.ts`, `system-catalog-letters-shared.ts`, `system-catalog-assignment.ts`, `system-catalog-assignments.ts`, `system-catalog-assignments-ids.ts`, `system-catalog-contract.ts`, `system-catalog-contract-scheme.ts`) — данные, которыми владеет код. `CatalogBootstrap` применяет ревизию, пока сущность не правили руками (`customizedAt IS NULL` и `catalogRevision` меньше текущей): создаёт недостающее, обновляет стадии/переходы по `code` (включая `resultIssued` и `readOnlyFields`), архивирует живые переходы вне каталога, привязывает системные атрибуты (`ensureBindingConfigs`) и засевает через порты системные виды папок (`NODE_KIND_CATALOG_SEEDER` — «Комплект», ревизия 2, #557), тип проекта «Договор» с деревом папок, формой, ролями, схемой работ и патчем маршрута (`PROJECT_TYPE_CATALOG_SEEDER`, ревизия 3, #468/#38/#638/#469) и закреплённые списки «Сметы» и «Пульс» (`SAVED_VIEW_CATALOG_SEEDER`, #638/#469). Настроенное не трогается никогда (лог `catalog.skip_customized`). Применённая ревизия — системная публикация: `version++` и `workflow.published` (пересчёт групп — тем же фоновым заданием). Каталог описывает задачи (`system-catalog*.ts`, ревизия стандартных 8, ревизия «Разработка комплекта» 4, «Изменение» 3, «Задание смежнику» / «Задание сметчикам» / «Смета» 1 — #557/#638) и письма (`system-catalog-letters.ts`, ревизия 11 — #463). Поддерживаются плейсхолдеры `@stage:`, `@transition:`, `@action:`, `@template:`, `@type:`, `@dict_item:`, `@field_number:<uuid>`.

Содержимое сверх стадий и кнопок — шаблоны задач типа (#436), действия без смены статуса (#633) и правила процесса (#448) — живёт в `catalog-content.ts` (типы), засевается `catalog-seed.ts` в том же порядке: типы → шаблоны типа → маршрут (стадии → кнопки → действия → правила). Ссылки в JSON шагов, условий, проверок и событий адресуются **кодами** каталога и подменяются на id в транзакции бутстрапа (`catalog-refs.ts`): `@stage:<code>` — стадия своего маршрута, `@transition:<code>` или `@transition:<workflowCode>/<code>` — кнопка своя или чужая, `@template:<typeCode>/<templateCode>` — шаблон задачи типа, `@type:<typeCode>` — тип процесса. Неизвестный код — ошибка засева (`CatalogPlaceholderError`), а не ссылка «в никуда». id, которых нет в БД до записи (правила, шаблоны, новые кнопки), детерминированы — uuid v5 от кодов (`catalog-ids.ts`): повторный засев находит ту же строку, «засев один раз» остаётся идемпотентным.

## События (`WORKFLOW_EVENTS`)

`workflow.type_created` (с `category`) / `type_updated` (поля — имена свойств и разделов `config.*`) / `type_archived` / `published` (с `category`, `moves`, `restates`) / `layout_changed` — **без audience**: gateway рассылает их всем авторизованным сокетам (комната presence), клиенты инвалидируют каталоги. Прежние `task.type_*` / `task.workflow_*` зарезервированы и не эмитятся (#428); история задач читает старые записи event log.

Подписка на чужие события: `project.type_copied` (#857) — `events/project-type-copied-scope.handler.ts` дописывает копию типа проекта в `config.creation.excludedProjectTypeIds` каждого типа записи (задача и письмо), исключавшего основу, тем же путём, что окно типа (#665: без `customizedAt`, событие `workflow.type_updated {fields:['config.creation']}`); не исключавшие основу не трогаются, повторная доставка — no-op.
Подписка на собственные события: `StageFlagsCacheInvalidatorHandler` (`events/stage-flags-cache-invalidator.handler.ts`, #1431) сбрасывает 30-секундный `StageCatalogCache` при `workflow.published`, `workflow.type_created`, `workflow.type_updated`, `workflow.type_archived`.

## Границы

- Движок не пишет таблицы сущностей и не знает их прав/ролей — только через адаптер.
- Таблицы `workflows.kind = personal` остаются в БД до drop-миграции #439 (личный «Мой план» снят в #438).
- Журнал `transition_records` пишет **движок** в транзакции перехода (адаптеры его не трогают): одна строка на каждый `execute` — кнопка, DnD. Действие без смены статуса (#633) пишет строку `record_kind = action` с `action_id`, `from_stage_id = to_stage_id` (время в статусах не разрывается). Колонки: `entity_kind/entity_id`, `transition_id`, `action_id`, `from_stage_id/to_stage_id` (фактическая цель после `route_if`), актор или правило, `record_kind`, `comment`, `result_id` (ревизия итога, uuid), `fields` (только изменённое окном), `time_entry_id`, `answers` (задел #381). Индекс `(entity_kind, entity_id, created_at DESC)` покрывает историю карточки и «кто сдал работу» (#430).

## Окно перехода (#380)

`WorkflowTransition.form` — часть документа маршрута (ADR-0021): `{ enabled, title?, sections[] }`, разделы закрытого реестра (`fields | time | result | result_files | comment`). Публикуется вместе с кнопкой; `GET /workflows/:id` отдаёт форму (legacy-секции `result_messages` автоматически санитизируются в `parseForm`, #2090), DTO кнопки (`WorkflowTransition`) — `form` (null — выключено) и `validators`. `WorkflowTransition.press` — настройка «кнопку жмут несколько» (#434): `sources / quorum / order / excludeAuthor`, публикуется и читается тем же документом; раунд сбора хранит снимок `form`/`config` на старте.

Порядок `execute` (одна транзакция): замок → субъект по состоянию ДО окна → условия «кто» → сверка `form` с эффективным окном (`effectiveWindowSections`: настройка ∪ гейты) → `adapter.applyForm` (поля/время/итог) → субъект ПОСЛЕ окна → гейты и обход → замки исполняемой кнопки → `applyStage` → журнал. Выбор по целевой стадии (DnD) может иметь несколько кандидатов: окно применяется к первой кнопке без обязательного окна, исполняется первая, чьи гейты прошли; если исполняемая кнопка — не та, окно и замки относятся к исполняемой, а заменная кнопка с обязательным окном даёт 422 (жест окно не открывает). Выбор по `transitionId` не переигрывается. Ошибки: 422 `WORKFLOW_TRANSITION_FORM_INVALID` (`details { transitionId, missing[], unexpected[] }`) — лишний/пропущенный обязательный раздел или DnD в кнопку с обязательным окном; 409 `WORKFLOW_TRANSITION_BLOCKED` — гейт после окна. Обязательность содержимого — только гейты (Р3): новый валидатор `result_files { min 1..5 }` считает живые вложения итога (стикеры не считаются).

- **Строгость и надёжность шагов (#1109):** `form.steps` сверяется с шагами исполняемой кнопки/действия — чужой `stepId` даёт 422 `WORKFLOW_TRANSITION_FORM_INVALID` (`unexpected: ['steps.<id>']`), а не молча игнорируется. При DnD коллективная кнопка с непройденным гейтом уступает обычной запасной: гвард сбора проверяет фактически исполняемую кнопку, а не первую выбранную. Транзакции нажатий повторяются один раз при deadlock/конфликте сериализации (`40P01`/`P2034`/`40001`, `TransactionRunner.runRetryable`): первая попытка откатывается целиком, повтор безопасен.
- **Цена панели кнопок (#1109):** живой замер в песочнице `:4203` (ночные данные, 30 запросов на карточку) — `GET /tasks/:id/transitions` p50 ≈ 116 мс / p95 ≈ 180 мс, `GET /tasks/:id/actions` p50 ≈ 48 мс / p95 ≈ 66 мс. `StepInputs.decorate` читает субъект и маршрут один раз на панель (тест), серверного кэша нет: в бюджете NFR p95 < 200 мс, веб держит ответ 30 с и обновляет его мутацией/WS. Кэш не вводим; при росте числа шагов/формул — пересмотреть по тем же замерам.
- **Кастомные атрибуты** (#431, ADR-0029; ревизия #631): ключ `cf.<uuid>` допустим и в разделе `fields` окна, и в гейте `fields_required`. Факты гейта (`WorkflowGateFacts`) несут `customFields` (значения), `activeCustomFieldIds` (весь реестр портала) и `inTypeCustomFieldIds` (привязанные к типу процесса); неизвестный (удалённый) ключ переход не блокирует. Публикация проверяет документ с фактами типа маршрута: неизвестное поле — `custom_field_unknown`, существующее, но не привязанное к типу, — `custom_field_not_in_type`; глобального `hidden` нет (О2 #631). Значения окна приходят вложенной картой `form.fields.customFields.<id>` и пишутся общим писателем владельца.
- **Письма** (категория `letter`, #55; ревизия 12 — #463/#464): адаптер модуля `correspondence`; каталог сеет типы «Входящее», «Информационное» и «Исходящее письмо», серии «Вх»/«Исх» (`number_series`) и ревизию **на маршрут** (`CatalogWorkflow.revision`: задачи 8, письма 12 — правка писем не поднимает версии задач). Маршрут входящего: «Новое» → «На резолюции» (кнопки резолюции жмёт адресат: «На исполнение» с окном реквизитов и гейтом заполненности, «Расписать сразу» — поручение на каждого отмеченного сотрудника, «Для ознакомления») → «Расписывается» (действия «+ Поручение» и «Сменить исполнителя письма», «Поручения расписаны» с гейтами «проект указан» и «есть поручение», «Поручения не требуются», «Вернуть руководителю») → «В работе» → «Ждёт закрытия» (закрытия расписавшего, «Вернуть в работу») → итоги; ветка «Ознакомление» → «Ознакомлены»; отмены канцелярии — как раньше. Маршрут исходящего (`system-catalog-letters-outgoing.ts`, #464): «Черновик» → («На согласовании», коллективная кнопка кворум `all`) → «На подписи» (коллективная кнопка кворум `any` + служебная кнопка канцелярии) → «На регистрации» (шаг `assign_number` серии «Исх») → «Готово к отправке» (окна `delivery_mail` / `delivery_other`) → «Отправляется» → «Отправлено»; «Отменено» / «Аннулировано». Универсальное условие `press_participant` открывает кнопку (например, возврат) участникам активного раунда сбора отметок. Действие «Передать другому руководителю» пишет адресата и уведомляет его. Правила входящего: «Итог поручения в чат» (сообщение шага с итогом записи события), «Все поручения с итогом» (письмо «В работе» и все созданные задачи закрыты → служебная кнопка `auto_awaiting` + уведомление расписавшему), «Поручение вернулось в работу» (письмо «Ждёт закрытия» → `auto_back`). Служебные кнопки (`intent: 'service'`) держателя не дают, их жмёт автоматика. Второй входящий тип «Информационное письмо» (`letter-incoming-info`, маршрут `letter.incoming_info`) — письмо только для ознакомления: «Новое» → «На резолюции» (регистрация с общей серией «Вх» и отмены канцелярии) → «Ознакомить» (окно получателей и срока, гейт заполненности) → «Ознакомление» → «Ознакомлены» сбором отметок; кнопок и действий поручений в маршруте нет. Тип задачи «Поручение» (`task.assignment`, `system-catalog-assignment.ts`) идёт маршрутом «Стандартной» и несёт шаблон `assignment`: название — тема письма, описание — текст резолюции письма, срок — срок письма, исполнитель — выбирают в окне.
- **Нумерация** (`numbering/`): `NumberSeriesService.next` — низкоуровневая выдача группы `(series_id, scope_key)`: upsert `number_counters` в транзакции перехода, рендер номера из шаблона серии (сегменты counter/literal/year/month/field, `number-template.ts`), первый номер группы — `start_value`; год/месяц — по `COMPANY_TIMEZONE`. Пост-действие `assign_number` в `execute` выдаёт номер до смены стадии (`nextForType` — серия из `config.numbering` типа, ключ группы — период-часть), адаптер получает `meta.numbering`, журнал — `fields.number`. Тип без `config.numbering` и битый шаблон серии — 409 `WORKFLOW_NUMBERING_NOT_CONFIGURED`. Правило серии «разрез × период × шаблон × старт» (#630, Пакет 0: хранилище; заготовки разреза/формула и counter-атрибут — Пакет 2).
- **Замок каталога писем** (`catalog/letter-lock.ts`, Р4): замок снят для обоих направлений (`LOCKED_LETTER_DIRECTIONS` пуст — входящие открыты в #463, исходящие открыты в #464); форма создания, маршрут и переходы всех типов писем редактируются в «Процессах».
- DTO типа гидрирует `numbering {seriesId, prefix, reset}` пачкой (`seriesRefs`); публикация проверяет `numberingConfigured`.

## Правила v2 (#430)

- **Итог `rejected`** — третий итог закрытой стадии: CHECK `workflow_stages_outcome_values_check` расширен expand-миграцией; уведомление `task.rejected` уходит автору и исполнителю; `isCompletedState` и SQL `done_count` не считают `rejected` выполненной.
- **Смысл кнопки `intent: action | service`** — колонки `workflow_transitions.intent` и `workflow_actions.intent` (#438: у `WorkflowAction` дефолт `'service'`); умный дефолт переходов `smartIntent` (пауза/итог «Отменена» → `service`); публикация, копия типа и сид каталога переносят поле. DTO `WorkflowTransition` и `WorkflowAction` отдают `intent` редактору, проекции «Моих действий» (`awaitingOf`) и главной кнопке карточки канбана (`TaskPrimaryActionService`).
- **Пропуск по актору** — `route_if: approver_is_actor`: контекст `engine/approver-context.ts` считает актора утверждающим, если он проходит условия единственной основной action-кнопки целевого статуса без обхода, её гейты выполнены, условие «кто видит» непустое и нет обязательных разделов окна. `creator_is_assignee` остаётся для старых документов.
- **Подсказки имён** — `GET /workflows/stage-names` (`workflow.manage`): имена неархивных стадий системного каталога (по `code`) и опубликованных маршрутов категории с числом маршрутов; подсказки показывают все, warning-и имён включены для пользовательских маршрутов (системные не шумят). В редакторе — комбоподсказки; публикация даёт warning-и `stage_name_shared`/`stage_name_similar`.
- **Проверки публикации** — `workflow-document-extra-checks.ts`: имена, дубли целей (`duplicate_transition_target`), разрешимость `approver_is_actor` (`approver_rule_unresolvable`); `action_without_visibility` — для задач, не для писем. Warnings не блокируют публикацию; сервер отдаёт только 422 при ошибках, live-список показывает веб. Окна кнопок-переходов и действий проверяются одним набором правил (#740): дубли/бесполезные разделы, оформление, замки, удалённые и непривязанные атрибуты, формулы слотов — проблемы несут `transitionId` или `actionId`. Действие публикуется только с содержимым: окно включено, но разделов ноль — `action_window_empty` (пустое окно штамповало записи в журнал); без окна и без шагов — `action_without_form_and_steps`. В окне действия разрешены только разделы, смысл которых определён без смены статуса (`ACTION_FORM_SECTION_KINDS`): «Поля», «Трудозатраты», «Комментарий»; «Регистрация» (номер выдаёт переход) и разделы итога (`result`, `result_files` — ревизия итога обошла бы гейт `result_present` следующего перехода) дают `action_section_unsupported`. Текст отказа (`message`) собирает `publish-rejection.ts` из i18n контрактов и называет хозяина дефекта («В действии «X» включено окно, но не выбрано ни одного раздела…»), полный перечень — в `details.problems`. Коллективная кнопка (#434) проверяется `workflow-document-press-check.ts`: только задача, непустые источники, роли категории, поле «Сотрудник(и)», одна кнопка на статус, обычная кнопка-действие из конкретного статуса. Публикация с открытыми раундами сбора не меняет и не архивирует их кнопку — read-порт `WORKFLOW_PRESS_ROUNDS_READER` (tasks) отдаёт id, ответ `CONFLICT`: иначе движок при кворуме выполнил бы уже другой переход.

## Серии номеров (#630)

`number_series` / `number_counters` / `number_assignments` — таблицы «Процессов»; модуль атрибутов читает и пишет их только через порт `NUMBER_SERIES_STORE` (`ports/number-series.port.ts`, реализация `numbering/number-series.provider.ts`). Письмо-серии (`config.numbering` типа) живут там же: `nextForType` выдаёт «Вх-ГГГГ/N» без атрибута; счётчики атрибутов — серия 1:1 с определением. Счёт — `(series_id, scope_key)` = значения условий × период; upsert `last_value + step` сериализует параллельные выдачи; откат транзакции не тратит номер.

## Решающие вне задачи (#433)

- `decider_in` — третье условие «кто»: `{ kind: 'decider_in', source }`,
  источники — ближайший руководитель автора/исполнителя, сотрудники, поле
  «Сотрудник(и)», роль в проекте (#806: должность удалена — «любой держатель»
  не равен ответственному). `role_in` и `permission` остаются как были;
  несколько условий — «любой из».
- Единая точка правды — `matchesDecider(source, facts)` в
  `@nodus/contracts` (`workflows/decider.ts`): её используют движок,
  видимость задач и проекция держателей #438 (`awaitingOf`).
- Факты актора в контексте задачи собирает адаптер сущности через
  `TaskDeciders` (`WorkflowActorSubject.deciderFacts`); движок БД не знает.
  `targetCtx1` берёт факты из состояния ДО окна: окно не делает актора
  решающим.
- Вакансия перехода (`vacantDeciderTransitionIds`): все источники пусты →
  кнопку видит только `task.override_gate`, в `blockedBy` — `decider_vacant`,
  причина обязательна.
- Read-порт `WORKFLOW_RULES_READER` (`ports/workflow-rules-reader.port.ts`)
  отдаёт живые кнопки с `decider_in` — переходы И действия без смены статуса
  (#633/#634, поле `kind`; у действия `transitionId` — id действия, цели нет,
  `intent` читается из `workflow_actions.intent`). Битую строку правил
  пропускает с warn — чужой маршрут не роняет чтение задач.
- Решающий действия видит задачу (`TaskDeciders.taskIdsFor`, `isDeciderNow`) и
  нажимает действие тем же `canShow`, что и переход; «в любом статусе»
  действия не держит завершённую запись (как `actionOptions`). «Ждёт вашего
  решения» (`idsForStage`) — только переходы: действие не ждёт нового статуса.
- Публикация проверяет источники у переходов И действий: поле не user/users
  (`decider_field_not_user`), пустой список сотрудников — ошибка публикации
  (`decider_source_empty`; в уже опубликованном/мигрированном маршруте такой
  источник = вакансия), письма — `decider_not_in_category`, кнопка только для
  решающих с полями/временем/итогом — `decider_window_needs_rights` (в
  проблеме — `actionId` действия).
- Должность как источник удалена (#806, ADR-0025): существующие маршруты
  миграцией `20261125130000_remove_position_deciders` переписаны на текущих
  активных держателей (`employees`); архивная должность сохраняет держателей,
  вакантная даёт пустой список. Replay — `scripts/audit/806-migration-replay/`.

## Шаги кнопок (#634)

`rules.steps` — одно место шагов у кнопки-перехода, действия (#633) и правила
(#448). Каталог — `@nodus/contracts` `workflows/workflow-steps.schemas.ts`
(закрытый реестр): исполняемые — `set_fields` (изменить поля),
`set_participants`, `link_records`, `transition` (по кнопке типа или
«завершить с итогом»), `for_each`, `notify`, `post_message`, а также шаги
реестров (#636) `add_registry_row` (с опциональным `saveToField` для сохранения
ссылки на созданную строку в атрибут текущей записи), `update_registry_row` и
`delete_registry_row` (поиск по `ref_field` или рамке `self`/`folder`/`project`/`all`

- динамические условия `where`, порт `REGISTRY_STEP_WRITER`); «Ветвление»
  (`route_if`, `route_if_accept_required`) и «Присвоить номер» (`assign_number`)
  решают цель ДО смены статуса и есть только у перехода. Потолки — `STEP_LIMITS`
  (20 шагов, 10 вложенных, 100 записей за нажатие, глубина каскада 3).

Исполнение — `workflow/steps/step-runner.service.ts`: по порядку списка, в
транзакции нажатия, от имени системы (права нажавшего не наследуются, правила
данных владельца — да: замки, формульные ячейки, состав секретного проекта).
Условие «если» и выборки — общая выборка #635, формулы — `FORMULA_CELLS`.
Ошибка шага — `WORKFLOW_STEP_FAILED` с номером шага (`details.step`,
`stepKind`, `reason`); нажатие откатывается целиком, частичного выполнения нет.
Перевод: записи других типов, чем кнопка `to.typeId`, шаг не трогает; закрытые
записи пропускаются; шаги кнопки цели и правила запускаются только с отметкой
`runTargetSteps` («запускать»), глубже `STEP_LIMITS.cascadeDepth` — отказ
`cascade_too_deep`. `cascade` в `payload.via` — только про шаги кнопки цели:
правила этот флаг не касается, их запуск решают `onAutomation` и глубина
цепочки `chain` (ниже). Коллективную кнопку (#434) автоматика не нажимает —
отметки ставят люди: шаг получает причину `blocked`, публикация ловит такую
настройку (`step_transition_collective`). Источник изменения —
`AutomationContext` (у событий `payload.via`): история показывает «сделано
шагом кнопки „…“, нажал …».

Записи меняют владельцы через порт `core/ports/workflow-step-target.port.ts`
(`writeFields`, `changeParticipants`, `link`, `resolvePeople`); реализации
находит `WorkflowStepTargetRegistry` по `static readonly stepRecordKind`:
`task` (`tasks/workflow/task-step-target.ts`), `letter`
(`correspondence/workflow/letter-step-target.ts`), `project` и `node`
(`projects/ports/project-step-target.provider.ts`).

Шаг «Создать задачи по шаблону» (`create_tasks`, #436): одна задача или по
одной на каждое отмеченное значение, место шага, происхождение в
`record_origins`, защита от повтора под замком исходной записи. **Исполнитель —
свойство каждой задачи, а не шага**: шаблон задаёт правило (`assignee` в
`task-templates.schemas.ts`) — `people` (человек исходной записи/поля/роли,
один на все задачи шага), `picked` (отмеченный сотрудник; галочки —
сотрудники), `picked_head` (руководитель отмеченного подразделения; галочки —
`departments.ids` шага), `ask` (правила нет — нажавший выбирает в окне) или
`null` (постановщик). `editable` у правила — окно показывает исполнителя рядом
с каждой галочкой и разрешает замену (`form.steps[stepId].assignees:
Record<значение | '', userId>`); правило дало пусто (уволен, пустая роль, у
подразделения нет руководителя) — отказ шага `people_empty`, нажавшего молча не
подставляем. Руководителей подразделений отдаёт `ORG_STRUCTURE_READER.headsOf`
(то же поле `departments.head_id`, что у `managerChainOf`, без подъёма по
дереву), вопросы окна собирает `workflow/steps/step-inputs.service.ts`.

Режим `rows` (#463, «Расписать сразу»): окно спрашивает строки поручений —
название, исполнитель и срок на строку (`form.steps[stepId].rows`, 1..30), по
задаче на строку. Строка перекрывает значения шаблона (название, исполнитель,
срок) и заменяет исполнителя правила без `editable` — строку пишет нажавший;
исполнитель строки обязан быть действующим сотрудником, иначе отказ
`step_input_missing`. Происхождение задачи — `valueKey: null`, подпись « → имя» к
названию не добавляется, защита от повтора `untilClosed` к строкам не
применяется. Дескриптор окна несёт `rows: true` и `rowDefaults: { deadline }`
(срок шаблона тем же расчётом, что на нажатии), такой шаг в окно попадает всегда.

События: `workflow.step_notice` пишет `StepRunner`, адресатов разносит
`notifications/events/workflow-step-notice.handler.ts`; `workflow.step_message`
пишет `StepRunner`, сообщение в чат записи/канал проекта —
`chat/task-chat/workflow-step-message.handler.ts`.

Публикация проверяет шаги общей грамматикой
(`workflow-document-steps-check.ts`): шаг чужой категории или «только для
перехода» у действия, пустой шаг, выборка, которую шаг не умеет менять, поле не
у типа, источник людей не из поля «Сотрудник(и)», формула вне грамматики,
кнопка цели — не живой переход опубликованного маршрута типа
(`step_transition_unknown`) и не коллективная кнопка со сбором отметок
(`step_transition_collective`); факты `stepTransitionFacts`/`stepCollectiveFacts`
собирает `editor/publish-checks.ts`.

## Правила (#448)

Правило — «событие → условия → шаги» без нажатия (ADR-0037 п.7). Живёт в
документе маршрута типа (`WorkflowDraftDocument.rules`), публикуется вместе с
ним и хранится в `workflows.rules` (jsonb, часть версии — как форма создания):
одна история версий, одна проверка публикации, одно окно настроек. Документ
без раздела `rules` («старый» клиент, скрипт по API) опубликованные правила НЕ
трогает; чтение документа (`document-of.ts`) отдаёт разобранный общей схемой
раздел (пустой — явное «правил нет»).

- **События** (`workflowRuleEventSchema`): `record_created`, `stage_reached
{stageId}`, `result_issued` (достигнут статус с отметкой «результат выдан»),
  `field_changed {field}`, а также события строк реестров (#636)
  `registry_row_created` / `registry_row_updated` / `registry_row_deleted {registryId}`
  (запускаются обработчиками `RegistryRow*RuleHandler` с хостом `registry_row`).
  `field_changed` читается из правки записи (`task.updated.fields` /
  `letter_updated.changes` / `project.updated.fields`): окно перехода и
  действие меняют поля общими писателями, которые эмитят эти update-события,
  поэтому правило видит и их.
  В `stage_changed`/`action_pressed` списка изменённых полей нет намеренно:
  дублировать изменение в двух событиях — двойной запуск правила. Схема
  `field_changed` адресует только `cf.<uuid>`; системные поля окна (описание,
  срок, исполнитель) событием правила не являются.
  События дерева проекта `node_created {kindId}` / `node_field_changed
{kindId, field}` исполняются с хостом-папкой (ниже); `project_status_changed`
  в контракте есть, но источника нет до #856 — публикация маршрута
  задачи/письма проектные события отвергает (`rule_event_not_in_category`).
- **Запуск**: обработчики outbox `task.created` / `task.stage_changed` /
  `task.updated`, письма (`correspondence.letter_received` /
  `letter_stage_changed` / `letter_updated`) и дерева проекта
  (`project.node_created` / `project.node_updated`) —
  `rules/workflow-rule-events.handler.ts`. Тип записи и её стадия читаются
  портом общей выборки (`self`), маршрут типа —
  `ProcessTypesRepository.workflowIdOf`; чужих таблиц модуль не читает (I3).
  ОДНО задание BullMQ `workflow-rules` на событие × запись: в данных — список
  подошедших правил в порядке документа, воркер исполняет их последовательно
  (порядок правил на одно событие задан документом). `jobId =
<workflowId>__<recordId>__<eventId>` (двоеточия запрещены BullMQ, урок #150):
  повтор события не даёт второго запуска. Пачки — `addBulk` по
  `RULE_LIMITS.batch` (100). Продюсер `WorkflowRulesQueue` работает с
  `enableOfflineQueue: false` (и `maxRetriesPerRequest: 1`), чтобы при падении
  Redis `addBulk` быстро отклонялся и не подвешивал `EventDispatcher`.
  Транзиентные ошибки доступности Redis помечаются `retryForever: true`:
  `EventDispatcher` не снимает такой обработчик после
  `DISPATCHER_POISON_ATTEMPTS`, а ждёт восстановления Redis (задание при этом
  ставится с 3 попытками BullMQ); программные/валидационные сбои при живом
  соединении и прочие ошибки обработчика по-прежнему снимаются по общему
  правилу poison.
  Нагрузка: событие задачи/письма — до трёх
  чтений (выборка `self`, `workflowIdOf`, `publishedRules`) даже без правил;
  кэш/JSONB-фильтр не вводим до роста — при росте маршрутов оптимизировать
  `publishedRules` (version/TTL) и `rulesForRegistry` (jsonb `@>`/GIN).
- **Хозяин-папка** (`node_created`, `node_field_changed`, #38): правило живёт
  в документе маршрута схемы проекта; маршрут ищется через порт проектов
  (`bindingTargets.projectTypes` → `workflowId`), правила —
  `publishedRules(workflowId)`. `WorkflowRulesRepository.rulesForNodeKind` в
  рантайме не используется (оставлен под #38/тесты), поэтому «читает все
  маршруты на каждое событие» к нагрузке не относится. Вид берётся из события,
  у правки без смены вида — портом общей выборки (`self`). Задание ставится с
  хостом-папкой (`recordKind: 'node'`), по одному на маршрут; условия считаются
  по проекту папки (`self` — сама папка, `folder_tasks` — её задачи,
  `project_tasks` / `project_folders` / `folder_type_tasks` / `project` /
  `ref_field` / `created_from_this` — от её проекта; задачи-относительные
  субъекты и `created_source` у папки пусты), шаги меняют папку существующей
  целью `node` (`projects/ports/project-step-target.provider.ts`). «Уведомить»
  и «Написать в чат» у папки — отказ шага `record_unsupported`: события
  `workflow.step_notice` / `step_message` несут `recordKind` только задачи или
  письма. Публикация маршрута задачи/письма эти события пока отвергает — в
  проде правил папок нет до #38, движок и тесты работают уже сейчас.
- **Исполнение** (`rules/workflow-rules.worker.ts`): своя транзакция на запуск (`runRetryable`, транзиентные ошибки БД `40P01`/`40001`/`P2034`/`P2028` пробрасываются в retry BullMQ без инкремента сбоев и автоотключения правила) — дедуп по `(rule_id, record_id, event_id)` → правило включено (документ и `disabled_at`) → изменение не от автоматики (`payload.via`, `formulaWrite` или `automatic` при `onAutomation: false` → пропуск; пересчёт формул пробрасывает `payload.via` через `AutomationContext.runWithEventVia`) → цепочка правил не длиннее `RULE_LIMITS.chain` (3; событие от правила несёт `payload.via.chain`, событие человека — 0, шаг кнопки цепочку проносит (`via.kind='step'`, `chain`) — лимит держится и через мост «правило → шаги кнопки цели → правило») → проверка активности и видимости владельца правила для всех `recordKind` (`project`/`node`/`task`/`letter`/`registry_row`) → условия по порядку общей выборкой #635 (`ConditionEvaluator.runtime`, актор — владелец правила, нет владельца — системный) → шаги тем же `StepRunner`, что у кнопок (общий кэш определений `sharedCache` и сквозной бюджет операций на запуск, `owner {kind:'rule'}`, отметка источника `payload.via.kind === 'rule'` с глубиной `chain`, перевод записей — через `WORKFLOW_ENGINE.execute` с `automation`). Ошибка шага откатывает транзакцию шагов; журнал `failed` пишется ОТДЕЛЬНОЙ транзакцией, счётчик серии +1.
- **Дедуп до эффектов**: уникальный ключ запуска вставляет строку журнала в
  транзакции шагов; гонку двух заданий ловит `P2002` → `RuleRunDuplicateError`,
  транзакция шагов откатывается целиком, задание выходит «дублем» — ни
  эффектов, ни счёта сбоя, ни второй строки (unified-model §7 «Повтор не
  плодит дубли»).
- **Журнал** — `workflow_rule_runs` (уникальный ключ запуска): `done` с
  отчётом шагов, `skipped` с причиной (`condition {index}`, `automation`,
  `chain`, `disabled`), `failed` (`step {details}` отказа `WORKFLOW_STEP_FAILED`
  или `error {message}`). Имена записей гидрируются при чтении портами ссылок
  задач/писем/проектов/папок/строк реестра; строки журнала с невидимым
  смотрящему хостом отфильтровываются в `WorkflowRulesService.runs` (папка видна
  только при видимом её проекте, #856). Целевая запись отказа шага
  (`reason.details.record`) пере-резолвится тем же механизмом — если она
  невидима смотрящему, отдаётся `record: null`, `hiddenRecord: true`, текст
  `detail` убран.
- **Автоотключение** — `workflow_rule_states` (`failures`, `disabled_at`):
  `RULE_LIMITS.failuresToDisable` (5) сбоев подряд → правило выключено,
  событие `workflow.rule_disabled` → уведомление владельцу
  (`notifications/events/workflow-rule-disabled.handler.ts`,
  `kind = rule_disabled`, источник — маршрут). Успех и ручное включение
  сбрасывают серию.
- **API** (`rules/workflow-rules.controller.ts`, право `workflow.manage`):
  `GET /workflows/:workflowId/rules/:ruleId/runs?limit=50`,
  `GET /workflows/:workflowId/rules/states`,
  `POST /workflows/:workflowId/rules/:ruleId/enable` (сброс сбоев и
  автоотключения; правило обязано быть в опубликованном документе).
- **Публикация** (`workflow-document-rules-check.ts`): пустые шаги, событие вне
  категории, статус события не из документа, удалённый атрибут события,
  уволенный владелец правила (`rule_owner_inactive` — живых сотрудников для
  владельцев собирает `editor/publish-checks.ts`), формула-условие вне
  грамматики — ошибки; включённое правило без владельца (`rule_owner_missing`)
  и два включённых правила на одно событие, где условия одного входят в условия другого
  (`rule_overlap`) — предупреждения. Шаги правила проверяются грамматикой
  действия (без `route_if` и «Присвоить номер»), путь шага — с номером правила
  («1.2»). Факты шагов (кнопка цели, шаблон задачи) собираются по всем
  владельцам, включая правила.
- **Черновые ссылки `new:*` (#1108):** публикация резолвит `new:*` только в
  `event.stageId`; `stage_is.stageId` в контракте — `z.uuid()`, `transitionId`
  шага — `z.uuid()` или пустая строка, поэтому `new:*` туда не сохраняется.
  Расширение схем под ссылки на новые статусы/кнопки — отдельное продуктовое
  решение, не долг движка.

## Общая выборка — один вход вычисления (#635)

«Какие записи → условие → сколько» описывается ОДНИМ способом
(`@nodus/contracts` `workflows/condition-query.ts`: субъект → предикаты И →
квантор all/any/none), и вычисляется в ОДНОМ месте —
`workflow/conditions/` (unified-model §7 «Одна выборка на всё»).
Проверки и условия кнопок (#635) работают сейчас; условия шагов (#634),
правила и ветки (#448, #38), показатели папки (#865) и расширенный фильтр
списков (#435) подключаются к ЭТОМУ входу и своего языка не заводят.

- **Что входит**: `ConditionEvaluator` (`evaluator.service.ts`) — рантайм на
  один вызов движка (кэш выборок/стадий/определений); чистая логика
  предикатов и кванторов — `condition-logic.ts` (unit-тестируется без БД);
  политика обхода — `override-policy.ts`. Множества записей читает порт
  `CONDITION_RECORDS_READER` (`custom-fields/ports/condition-records.port.ts`):
  композиция портов владельцев (tasks/correspondence/projects) мапит субъекты
  на выборки (`folder_type_tasks` досчитывается папками проекта → задачи
  папок), `project_tasks` — расширенный метод владельцев. Формулы (kind
  formula) — существующий `FORMULA_CELLS.evaluate` (истина = проходит).
- **Кто вызывает**: `WorkflowEngine` — условия `records`/`formula` в
  `canShow` ДО окна (кнопка с ложным условием скрыта, в обход интерфейса —
  те же проверки); причины валидаторов — ПОСЛЕ окна по живым данным
  (`blockedBy` в DTO до нажатия, 409 `WORKFLOW_TRANSITION_BLOCKED`
  `details.reasons` при нажатии). Предвычисление —
  `engine/gate-runtime.ts` (`precomputeGates`): без новых видов правил —
  ни одного запроса.
- **Два закона выборки**: квантор честный — полная выборка считает ВСЕ живые
  записи, включая невидимые актору (мягко удалённые исключены всегда);
  видимость одна — причина называет только видимые нажавшему записи (до 5 +
  `hiddenCount` «и ещё N без доступа»), фильтр — та же функция видимости,
  что у списков (порты владельцев `visibleTaskIds`/`visibleLetterIds`/
  `refsFor`).
- **Предикаты**: `type_is` (живой тип), `type_in` (любой из нескольких живых типов, до 20 UUID — используется в сохранённых списках и условиях, например «Сметы» #638), `field` (операторы eq/ne/gt/gte/lt/
  lte/contains/not_contains/in_any/filled/not_filled; совместимость с типом
  атрибута — матрица `CONDITION_FIELD_OPS_BY_TYPE` в contracts), `stage_is`
  (стадия маршрута типа записи), `system_state`, `outcome`, `result_issued`
  («результат выдан»: стадия записи отмечена в маршруте её типа ИЛИ стоит
  позже отмеченной по порядку маршрута (sortOrder) — «с этого статуса и все
  статусы после него»; нет отметок в маршруте — выдана = закрыта успешно).
  Отметка — колонка
  `workflow_stages.result_issued` (expand-миграция
  `20261127132111_workflow_stage_result_issued`), пишется публикацией и
  читается документом/копией типа.
- **Обход**: политика каждой непройденной проверки (`gateOverridePolicy`;
  пройденная проверка политику не спрашивает — её `extraUserIds` не дают
  прав, её `forbidden` не запрещает, `failedValidatorsOf` в gate-runtime):
  `forbidden` — не пускает никого (403 `WORKFLOW_GATE_OVERRIDE_FORBIDDEN`);
  `default` — руководство проекта записи (руководитель/помощники — факты
  `WorkflowActorSubject.projectRoles` собирают адаптеры) ∪ `task.override_gate`
  ∪ доп. сотрудники ∪ роль в проекте. Причина обязательна всегда;
  `overriddenGates`+`overrideReason` едут в историю (`stage_changed` meta и
  `transition_records`).
- **Как добавлять субъекты**: расширить `conditionSubjectSchema` и
  `CONDITION_SUBJECTS_BY_CATEGORY` (contracts) → метод чтения у
  владельца данных (порт) → маппинг субъекта в
  `custom-fields/ports/condition-records.provider.ts` → предикаты не трогать
  (они по записи, не по субъекту). Новые предикаты — в
  `condition-logic.ts` + матрица операторов + проверки публикации
  (`workflow-document-condition-check.ts`, факты — `editor/condition-facts.ts`).
- **Публикация**: чистые проверки `workflow-document-condition-check.ts`
  (субъект вне категории, удалённые тип/стадия/вид папки/атрибут, stage_is
  без type_is/type_in, несовместимый оператор — ошибки; `project_tasks`/
  `folder_type_tasks` без фильтра — предупреждение `condition_query_unfiltered`);
  АСТ формул-условий проверяет движок формул (`workflow-formula-checks.ts`,
  результат обязан быть bool).

### Ограничения и законы

- **Формула-условия и проверки актор-относительны**: контекст формул
  фильтрует конфиденциальные записи и область видимости актора (Р7/#632) —
  «честный» квантор по ПОЛНОЙ выборке даёт режим records: полная выборка
  включает невидимые актору записи (квантор не врёт), формулы — только
  видимые. Нужен квантор по всему множеству — проверка records, не формула.
- **Обход проверок у писем**: руководство проекта записи, доп. сотрудники
  (`extraUserIds`) и роль в проекте — как у задач; право `task.override_gate`
  у писем НЕ действует (fail-closed, отдельное право — будущая задача).
- **Потолок выборки**: `CONDITION_LIMITS.selection` (500 записей) — защита
  request-пути (как `FORMULA_LIMITS.selection` у формул). Выборка больше
  потолка НЕ считается: условие ложно, проверка держит кнопку с
  overflow-причиной («проверка не может быть посчитана»), записей-нарушителей
  и `totalCount` у такой причины нет. Списки множеств читаются одним
  запросом с общим потолком (`take LIMIT+1`, `folder_type_tasks` — одна
  пачка `nodeId IN (…)`), единичные выборки (self/project/ref_field)
  потолка не превышают.

## Системный посев «засев один раз» (ADR-0021, #557, #638)

`CatalogBootstrap` при старте идемпотентно сеет типы задач/писем, их маршруты, шаблоны, действия, правила, виды папок (`NODE_KIND_CATALOG_SEEDER`), сохранённые списки (`SAVED_VIEW_CATALOG_SEEDER`), патчи проектных маршрутов и типы проектов с деревом папок, ролями и схемой работ (`PROJECT_TYPE_CATALOG_SEEDER`). Все сидеры работают по ревизии и пропускают сущности с `customized_at IS NOT NULL` (ADR-0021); отсутствующие после ручной настройки плейсхолдеры пропускаются с предупреждением (`skipUnresolved`), не ломая старт приложения.

## Мост для действий и показателей папок (#865, ADR-0042)

- Порт `FOLDER_WORKFLOW_BRIDGE` (`ports/folder-workflow-bridge.port.ts`, реализация `FolderWorkflowBridgeProvider` в `WorkflowsPortsModule`) связывает модуль проектов с общим вычислителем условий и валидаторов (`evaluateActionConditions` до записи формы, `evaluateActionValidators` после записи в той же транзакции, `predicatePasses`, `ConditionEvaluator`, `overrideAllowed`), дескрипторами шагов (`StepInputs.inputsForHost` для `host.kind === 'node'`) и исполнителем шагов (`StepRunner`) без нарушения границ модулей (I3/I6). В рантайме моста шаг `transition` для действий папки жёстко запрещён (422).
- Общая выборка (`workflow/conditions/condition-logic.ts`) поддерживает ключи показателей папки `ind.<uuid>` через `ConditionRow.indicatorValues` (единый язык условий для задач, писем, проектов и папок).
- `GET /workflows/templates` (`TaskTemplatesController.listAll`) отдаёт живые шаблоны живых типов задач пользователям с правом `workflow.manage` или `project.setup.manage` (для настройки шага «Создать задачи» у действий типа папки).

## Экземплярные маршруты проектов, связи «по кнопке» и защита удаления (#38, ADR-0065)

- **Экземплярные `Workflow` проектов** (`owner_id = project.id`, `workflow_stages.source_stage_id`): редактируются строго через `PROJECT_WORKFLOW_BRIDGE.saveProjectInstanceWorkflow` (`ports/project-workflow-instance*.helpers.ts`) с `FOR UPDATE`, проверкой `ownerId === projectId`, `baseVersion`, `serverChecksOf`, `checkWorkflowDocument`, защитой текущей/пройденных стадий, открытых раундов `press` и серверных политик `override` при `!workflow.manage`. Общий редактор маршрутов типов (`WorkflowEditorService`, `WorkflowRulesService`) отсекает экземплярные маршруты (`ownerId !== null` → 404).
- **Журнал схемы в `workflow_rule_runs`** (`ports/project-workflow-runs.helpers.ts`): детерминированный `schemeEventKeyToUuid`, причина `{ kind: 'scheme', detail }`, выборка сработавших связей `firedSchemeEdgeIds`.
- **Порт `PROJECT_SCHEME_BUTTONS`** (`core/ports/project-scheme-buttons.port.ts`): лениво разрешается через `ModuleRef` в `StepInputs` и `WorkflowEngine` для связей «по кнопке» схемы проекта после собственных шагов кнопки; доменные гейты вех (`scheme_milestone`) вычисляются через хук `WorkflowEntityAdapter.transitionGateReasons` строго после `canShow`/`matches` в `WorkflowEngine.execute`.
- **Использование типа задачи в схемах** (`GET /workflows/types/:id/usage` в `ProcessTypesController`, `WORKFLOW_MANAGE`): обращается к `PROJECT_READER.taskTypeSchemeUsage`.
