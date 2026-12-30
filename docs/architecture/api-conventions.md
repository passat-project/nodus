# Конвенции API и каталог доменных событий

Читать: перед изменением любого API-эндпоинта, DTO или события.

## API

- REST, префикс `/api/v1`; OpenAPI-спецификация генерируется из кода (декораторы контроллеров + те же zod-схемы `@nodus/contracts` через нативный Standard Schema, ADR-0006), публикуется на `/api/docs` только для авторизованных (middie-посредник с проверкой access-JWT — маршруты документации в обход гуардов). Паттерн аннотаций — `patterns.md`, «OpenAPI-аннотации».
- Запрос/ответ — JSON; ошибки — единый формат `{ code, message, details?, traceId }`; коды ошибок — перечисление в `packages/contracts`.
- Мутации принимают заголовок `Idempotency-Key` (генерируется клиентом); повторный запрос с тем же ключом возвращает первый результат.
- Списки: курсорная пагинация `?cursor=&limit=` (≤ 100, по умолчанию 50), сортировка детерминирована. **Ответ списка — `{ items, nextCursor }`** (`nextCursor` — opaque-токен или `null`); totals/offset/pageInfo не возвращаются.
- **Поиск и фильтры списков (I2):** поиск по списку — `?search=` (подстрока по человекочитаемым полям сущности: номер/название/код; серверный, во всей выдаче — не только по загруженной странице); глобальный поиск `GET /search` использует `?q=` и `?conversationId=` (сообщения одной беседы, #956). Фильтры списков — `?filter[<поле>]=<значение>`, множественные значения через запятую, диапазоны дат — `filter[<поле>][from|to]`; поля фильтруемости объявляются в zod-схеме query списка (сейчас часть фильтров на моках клиентская, `shared/views/list-filters`; на проде — серверная без смены контракта).
- Все даты — UTC ISO 8601.
- **Универсальная адресуемость:** каждая сущность портала (и каждый адресуемый внешний объект — элемент BIM-модели, позиция каталога ресурсов, пункт нормативного документа) имеет стабильный URI вида `portal://{тип}/{id}` и соответствующий deep link. Слайдеры, связи EntityLink, будущие ИИ-агенты и модули ссылаются на объекты только через этот URI.
- WebSocket-протокол: gateway рассылает **доменные события каталога ниже с теми же именами** (например `chat.message_sent`, `task.updated`), envelope `{ type, payload, seq, ts, actorId? }` (`actorId` — автор действия из `events.actor_id`, у системных событий отсутствует; клиент гасит им эхо собственной мутации и не глушит по нему правки коллег); клиент хранит `seq` для догрузки пропущенного после reconnect. Отдельного WS-каталога не существует — маппинг имён не требуется. Клиент применяет событие **локально в кэш без рефеча**, когда payload несёт полный DTO и локальная непрерывность проверяема (например `chat.message_sent`: эхо своей отправки заменяет темп по `clientMessageId`); рефеч — по дырам, правкам/удалениям и отсутствии кэша (сервер — единственная истина в последней инстанции). Эфемерные события транспортного слоя (`chat.typing`, `presence.*` — схемы в `packages/contracts/src/events/realtime.ts`) доменными не являются, в каталог не попадают и не персистятся.
- Изменение API = обновление zod-схем в `packages/contracts` и OpenAPI-аннотаций **в том же коммите**.

## Сквозные механизмы каждой мутации (I7, I9)

- Каждая мутация API идемпотентна (`Idempotency-Key`, client-generated ID). Значение ключа чата клампится 1–128 символов на входе (`readIdempotencyKey`): ключ становится broadcast-полем `clientMessageId` DTO/WS (#243); длиннее — сервер молча генерирует свой.
- Каждое изменение сущности — доменное событие через transactional outbox (запись в `events` в той же транзакции, что и изменение).
- Каждое действие пользователя — запись в аудит.
- Тяжёлые операции (отчёты, конвертация превью, дайджесты) — только фоновые задачи BullMQ; HTTP-запрос тяжёлую работу не выполняет.

## Каталог доменных событий (расширяется только добавлением)

```
# Реализованные (эмитятся кодом; payload-схемы — packages/contracts/src/**/*events*.ts)
directory.user.created / updated / deactivated / activated / deleted / email_changed  # deactivated/email_changed — gateway рвёт WS-сокеты пользователя (при keepSessionId — auth:reauth текущей сессии)
directory.department.created / updated / deleted  # deleted {departmentId, name, parentId, childDepartmentIds, userIds}; archived — историческое, с #881 не эмитится
directory.position.created / updated / archived
directory.role.created / updated / deleted  # updated — ТОЛЬКО name/description (состав прав несёт permissions_changed)
directory.role.permissions_changed  # {roleId, permission, granted} — любое реальное изменение состава прав роли, по событию на право; аудит пишется на каждый вызов, событие — только при изменении (#379, ADR-0034)
directory.role.members_changed  # {roleId, kind: 'user'|'department', targetId, added} — реальное изменение состава роли (#379); без audience, gateway пока не маршрутизирует (подписчики — #382)
directory.role.access_changed  # {roleId, reason: 'membership'|'permissions', userIds} — у этих сотрудников изменился набор действующих прав роли (#866, AUD-002): auth отзывает их access-токены; gateway пока не маршрутизирует
workflow.type_created / type_updated / type_archived / published / layout_changed  # «Процессы» (ADR-0024, реализованы #428): каталог типов и маршрутов, без audience — всем; заменяют task.type_* / task.workflow_*
workflow.rule_disabled  # правило процесса отключилось само после серии сбоев (#448): {workflowId, ruleId, ruleName, ownerId} — уведомление владельцу пишет модуль уведомлений (kind = rule_disabled)
task.created / updated / status_changed / stage_changed / personal_stage_changed / assigned / completed / overdue
task.time_logged / time_updated
task.participants_changed / checklist_changed / result_set / relation_changed / deleted / timer_started / timer_stopped / timer_paused / timer_resumed  # timer_* — личные события владельца таймера (audience=[userId]), в историю задачи не идут; paused/resumed (#1049): {taskId, number, audience, entryId, userId}; повторная пауза/продолжение — семантический no-op без события и аудита
task.comments_counted  # пересчитан счётчик комментариев = сообщения беседы задачи (#252): клиенты ставят значение без рефеча досок
task.personal_stage_created / personal_stage_updated / personal_stage_archived / personal_stage_changed  # УСТАРЕВШИЕ после «Моих действий» (ADR-0026): личные колонки сняты; имена зарезервированы
task.type_created / type_updated / type_archived / workflow_published / workflow_layout_changed  # УСТАРЕВШИЕ (ADR-0024): движок в модуле «Процессы» — эмитятся `workflow.*`; имена зарезервированы, не эмитятся с #428
correspondence.letter_received / letter_registered / letter_stage_changed /
correspondence.letter_closed_unregistered / letter_updated /
correspondence.letter_participants_changed / letter_deleted
  # Корреспонденция (#55, ADR-0027): letter_received — приём почты/ручное создание
  # ({letterId, typeId, direction, source, fileIds}), letter_registered — переход с выдачей
  # номера ({letterId, regNumber, …состав}), letter_updated — правка реквизитов {changes},
  # letter_stage_changed — любой переход маршрута (recordId/причина — блок чата),
  # letter_participants_changed — присоединение/состав, letter_deleted — спам.
  # letter_sent — зарезервировано (#464)

task.type_changed
chat.conversation_created / conversation_updated / member_added / member_removed / member_role_changed / message_sent / message_edited / message_deleted / message_read / message_pinned / message_unpinned / reaction_added / reaction_removed / thread_created / poll_vote / poll_closed / poll_edited
chat.reactions_read / mentions_read  # личное гашение непросмотренных реакций и упоминаний (#1845): только user-комната владельца (синхронизация устройств)
chat.favorite_added / favorite_removed / favorite_updated  # личные закладки #171: только user-комната владельца (не рассылается участникам)
chat.link_preview_ready  # превью ссылки дозрело фоном (#212, ADR-0018): комната беседы, клиенты патчат карточку без рефетча
chat.attachment_preview_ready  # серверная миниатюра вложения догенерилась фоном (#221): комната беседы, патч thumbnailUrl без рефетча
chat.sticker_pack_created / updated / deleted · chat.sticker_added / removed · chat.sticker_pack_installed / uninstalled  # стикер-сообщение rides на message_sent (вложение kind='sticker' со снапшотом пака, #143); payload пака несёт scope+audience: корпоративный — всем, личный — владелец+установившие (#318)
chat.attachment_updated  # мост file.version_created → беседы с этим вложением (#182)
file.version_created     # новая версия файла (колбэк ONLYOFFICE, #138)
notification.dispatch_requested / dispatch_batch / read  # dispatch(_batch) — снимок(пакет до 200) для тоста; read — синхронизация вкладок
home.dashboard_updated  # Главная (#1201, ADR-0058): {scope, scopeId, revision}, широковещательно в presence — клиенты обновляют корпоративный дашборд без F5
kb.space.created / updated / access_changed / archived / restored / linked / unlinked  # База знаний (#1208, ADR-0059): {spaceId, projectId?}; archived/restored переиндексируют статьи базы в `search_documents`
kb.page.created / updated / published / moved / archived / restored / deleted  # База знаний (#1208, ADR-0059): {pageId, spaceId, affectedPageIds}; `SearchIndexKbHandler` обновляет проекцию поиска по `affectedPageIds` (задел под индексатор RAG #1209)
absence.created / updated / deleted / settings_updated  # Отсутствия (#1097, #1485, ADR-0057): broadcast в presence без приватных полей; клиенты обновляют график/статусы, а counters/requests только при `userId === me || canApprove`
absence.counters_changed  # Отсутствия (#1485): адресное `{ audience, reason?: 'seen' | 'reminder' }` в `user:{id}` (gateway вырезает `audience`); `reason: 'seen'` обновляет только счётчики без пересортировки «Моих»
absence.requested / requested_urgent / approved / rejected / reminder  # Отсутствия (#1485): внутренние события для `AbsenceNotificationsHandler`, в gateway/WS не маршрутизируются (приватность причин)
notification.acked       # выпилено ревизией 05.10 (ack-механика удалена), не эмитится; имя зарезервировано

# Задел (модуль ещё не реализован; имена зарезервированы — уточняются тем же PR, что вводит модуль)
calendar.event_changed  # #471: адресное обновление сетки, карточки, занятости и Главной. Состав аудитории не передаётся клиентам.
calendar.invited / event_updated / event_cancelled / rsvp_changed / reminder_triggered / resource_detached  # Внутренние события для уведомлений, не WS.
resource.booking_return_due  # Персональное напоминание о возврате, не сигнал перечитать Гант.
dictionary.created / updated · dictionary.item_created / updated / deleted  # реализованы #431 (Р10): запись вариантов атрибутов; reorder эмитит dictionary.updated
workflow.press_recorded / press_round_completed   # «кнопку жмут несколько» (ADR-0025): отметка участника, кворум набран
project.created / updated / stage_changed / action_pressed / participants_changed  # ADR-0030, реализованы #52/#856; stage_changed — смена стадии маршрута проекта ({projectId, typeId, workflowId, fromStageId, toStageId, fromStageName, toStageName, systemState, recordId?, transitionName?, comment?}); action_pressed — действие маршрута проекта без смены статуса; participants_changed {projectId, changedUserIds, reason?: manual|join|leave|visibility, changes?: [{userId, action: added|removed|role_changed, from, to}], visibility?} — действия состава и следствие смены видимости (#699)
project.roster_synced  # автоматический пересчёт состава (#699): проекция из задач и синк руководства; {projectId, changedUserIds} — потребители ростера (канал, кэш видимости) обрабатывают наравне с participants_changed, вкладка «История» не показывает
project.node_created / node_updated / node_moved / node_deleted  # дерево проекта (#467, ADR-0030 «Дополнение»): папки, события — аудит-след структуры; node_created {projectId, nodeId, parentId, kindId, name} (пакет — по событию на папку), node_updated {projectId, nodeId, fields[], name?, code?, kindId?, customFieldChanges?[{fieldId, from, to}]} — fields несёт ключи `cf.<id>` изменённых атрибутов (#556), node_moved {projectId, nodeId, parentId, previousParentId}, node_deleted {projectId, nodeId, parentId}; gateway их не маршрутизирует (реалтайма структуры до пилота нет)
project.node_kind_changed  # каталог видов папок (#556, ADR-0030 «Реализация»): {kindId, change: created|updated|archived|restored, fields[]} — каталожное, gateway рассылает в presence (О6); узлы по-прежнему без реалтайма
project.type_changed       # каталог типов проектов (#631, Р10): {typeId, change: created|updated|archived|restored, fields[]} — форма типа и привязки атрибутов перечитываются у всех
project.type_copied        # тип проекта создан копией (#857): {typeId, sourceTypeId} — rides рядом с type_changed(created); подписчик «Процессов» повторяет для копии исключения «где создаётся» основы (#665); каталожное, без audience
project.archived / roles_changed / schema_published  # ADR-0030, имена зарезервированы (не эмитятся)
crm.counterparty_created / counterparty_updated / counterparty_archived / counterparty_restored / counterparty_deleted / contact_changed  # ADR-0033, реализованы #460
correspondence.letter_received / letter_registered / letter_closed_unregistered / letter_stage_changed / letter_updated / letter_sent  # ADR-0027
correspondence.assignments_requested        # не вводится (ADR-0027 «Дополнение (16.11)»): поручения создаёт шаг «создать задачи по шаблону» (#436); имя не использовать
correspondence.relation_changed / confidentiality_changed
custom_field.definition_changed  # #431/#631: {definitionId, change: created|updated|deleted|reordered, fields?} — каталожное, без scope (одно определение на портал); значение атрибута — в событии изменения сущности (task.updated.customFieldChanges[{fieldId, from, to}], ≤ 50, long_text обрезан до 500)
registry.created / updated / archived / row_created / row_updated / row_deleted  # #636/#557: реестры и их строки; статус строки ведётся обычными атрибутами, системного аннулирования нет
```

Поле `audience` в payload событий (`task.*`, `chat.sticker_*`, `project.created/updated/stage_changed/action_pressed/participants_changed/roster_synced`) — служебная адресация для gateway (user-комнаты); клиенту не доставляется — gateway вырезает его до отправки (#328, #646). Проектные события адресные: имя/шифр секретного проекта не уходят в общий presence.

**Каталожные события** — `workflow.type_created / type_updated / type_archived / published / layout_changed`, `custom_field.definition_changed`, `dictionary.*`, `project.node_kind_changed` и `project.type_changed` (реестр атрибутов, справочники, виды папок и типы проектов видят все — gateway рассылает в presence-комнату, явные списки `CUSTOM_FIELD_CATALOG_EVENTS`/`DICTIONARY_CATALOG_EVENTS`/`PROJECT_CATALOG_EVENTS`) (модуль «Процессы», #428; прежде — `task.type_* / task.workflow_*`, #378) — БЕЗ `audience` (`workflow.layout_changed` — сохранена расстановка холста без новой версии: клиент перечитывает только документ этого маршрута, кнопки задач не трогает): каталог типов и маршрутов виден всем, gateway рассылает их всем авторизованным сокетам (комната presence, паттерн корпоративных стикерпаков). Список каталожных событий у gateway — **явный** (`WORKFLOW_CATALOG_EVENTS`), а не префикс `workflow.`: у ADR-0025 будут некаталожные `workflow.*` со своей адресацией. Клиент инвалидирует типы/статусы/маршруты. Доменные данные события (составы `memberIds`/`userIds` событий беседы) уходят клиенту как есть.

**Правила событий:**
- Префикс = имя модуля-владельца в единственном числе (`tasks` → `task`, `workflows` → `workflow`, `correspondence` → `correspondence`); дефисы в имени модуля заменяются подчёркиваниями (`custom-fields` → `custom_field.*`).
- Событие — факт в прошедшем времени; payload минимальный (id + ключевые поля), подробности подписчик дочитывает через API.
- Каталог только расширяется: переименование и удаление существующих событий запрещено (это ломает подписчиков и историю). Новое событие — сначала в этот каталог в том же коммите. До пилота переименования допустимы решением владельца (`task.type_*` → `workflow.*`, #428/ADR-0024): старые имена остаются зарезервированными, история их читает.

## Коды ошибок (базовый набор, `packages/contracts/src/errors/`)

Системные коды, обязательные к единому использованию всеми механизмами (фильтр, пайпы, гварды, rate-limit):

```
VALIDATION_FAILED   # zod/валидация входа; details.issues — список нарушений
UNAUTHENTICATED     # нет/просрочена аутентификация
FORBIDDEN           # нет права (RBAC)
NOT_FOUND           # сущность не найдена / нет доступа
CONFLICT            # конфликт состояния (в т.ч. идемпотентность с иным payload)
RATE_LIMITED        # превышен лимит запросов
PAYLOAD_TOO_LARGE   # тело запроса или файл больше лимита (multipart, bodyLimit) — 413
UNSUPPORTED_MEDIA_TYPE  # content-type запроса маршрут не поддерживает — 415
INTERNAL_ERROR      # непредвиденное (без деталей наружу)
```

Доменные коды — по маске `MODULE_REASON` (`TASK_INVALID_STAGE_TRANSITION`, `LETTER_ALREADY_REGISTERED`), регистрируются в том же enum contracts. `message` — английский технический (для логов/отладки); русские UI-строки клиент берёт из i18n по `code` (I15).

### Таймер трудозатрат (#1049)

- Открытая запись `time_entries` (method=timer, ended_at NULL): `started_at` — начало ТЕКУЩЕГО рабочего сегмента, `accumulated_seconds` — секунды прошлых сегментов, `paused_at != null` — «на паузе» (сегмент не тикает). Частичный unique открытого таймера покрывает и paused: старт нового таймера закрывает прежний в любом состоянии.
- `POST /tasks/timer/pause` и `POST /tasks/timer/resume` — 200 `RunningTimer`, Idempotency-Key, аудит `task.timer_pause`/`task.timer_resume`. Семантически идемпотентны: повтор в текущем состоянии возвращает `RunningTimer` без нового события и аудита (флаг `AUDIT_SKIP_KEY` на запросе); без открытого таймера — 409 `TASK_TIMER_NOT_RUNNING`. События `task.timer_paused`/`task.timer_resumed` — личные (audience=[userId]).
- `RunningTimer`: `{ entryId, task, startedAt, state: running|paused, accumulatedSeconds, pausedAt, elapsedSeconds }`; `elapsedSeconds` считает сервер на момент ответа: accumulated + floor((now−startedAt)/1000) для running, accumulated для paused.
- Остановка: totalSeconds = accumulated + (paused ? 0 : floor((now−startedAt)/1000)); minutes = min(1440, round(totalSeconds/60)) — честное округление без принудительного минимума. Закрытие сбрасывает `paused_at` (закрытая запись не «на паузе»).

### Окно перехода и блок чата (#380)

- `POST /tasks/:id/transitions/:transitionId` принимает `form` (`.strict()`): `fields` (только поля раздела), `time` (1..1440 мин + дата), `result` (`text ≤ 5000`, `messageIds ≤ 50` уникальных), `comment ≤ 2000`. Состав сверяется с эффективным окном кнопки: лишнее или пропущенное обязательное — `422 WORKFLOW_TRANSITION_FORM_INVALID` (`details { transitionId, missing[], unexpected[] }`); гейт после окна — прежний `409 WORKFLOW_TRANSITION_BLOCKED` (`details.reasons`).
- `task.stage_changed` расширен (все поля optional — старые события их не несут): `recordId`, `transitionName ≤32`, `fromStageName ≤40`, `comment ≤2000`, `commentLabel ≤60`, `result { resultId, fileCount, messageCount }`, `previousAssigneeId` (окно сменило ответственного, #741: блок чата пишет бывший ответственный, даже если `sync` уже снял его с беседы). По ним чат пишет блок перехода.
- Вид сообщения: `kind` (`text | task_transition | task_action | task_press | letter_transition | poll`; #313 добавит `system`) + `payload JSONB`; DTO сообщения — `kind` и `block` (закрытый union по виду, `null` при выключенном/битом payload). Правка блока запрещена (403), кроме опроса — автор до первого голоса отдельным `PATCH …/poll`.
- `GET /chat/conversations/:id/messages/lookup?ids=` — до 50 id, только участник (иначе 404), живые сообщения в порядке `seq`; отсутствующие молча выпадают.

### Формы создания и состав карточки по типу (#432)

**Политика создания задачи — одна на сервере, на всех путях** (`POST /tasks`, `POST /tasks/:id/subtasks`, «Создать задачу» из чата, будущий ИИ-агент, #436): тип резолвится портом `PROCESS_CATALOG_READER.resolveType(typeId, { category, requireCreatable, actorId })` → скрытые значения формы (`applyCreationPresets`) → умолчания привязанных атрибутов → обязательные поля. Порядок важен: значение формы важнее введённого клиентом.

```
403 PROCESS_TYPE_FORBIDDEN      {typeId, reason: 'view' | 'not_creatable'}
409 PROCESS_TYPE_SYSTEM_LOCKED  {reason: 'default_type'}            # «Стандартный»: creatable/access
422 PROCESS_TYPE_FIELDS_REQUIRED {typeId, fields: CreationFieldKey[], reason: 'create' | 'clear'}
422 PROCESS_TYPE_PRESET_INVALID  {typeId, fields: CreationFieldKey[]}  # пресет ссылается на уволенного
422 CUSTOM_FIELD_VALUE_INVALID   {issues: [{fieldId, reason: 'not_in_type' | ...}]}
422 CUSTOM_FIELD_BINDING_INVALID {targetKind, targetId}             # привязка к архиву/глобальной переменной; неизвестная цель — 404
422 PROCESS_TYPE_NOT_ALLOWED_IN_PROJECT {typeId, projectId, projectTypeId}  # «где создаётся» (#665)
422 PROCESS_TYPE_PROJECT_REQUIRED       {typeId}                    # тип только в проекте
422 PROCESS_TYPE_FOLDER_KIND_REQUIRED   {typeId, nodeId, kindId}    # только в папке своего вида
```

- **`clear`** приходит из трёх мест: `PATCH /tasks/:id` (срок, описание, атрибут), окно перехода (тот же писатель полей) и снятие последнего участника обязательной роли (`DELETE /tasks/:id/participants/:userId`).
- **403, а не 409, на скрытый тип** (О7): клиент различает «нет доступа» (`view`) и «нельзя создавать» (`not_creatable`) — веб показывает разные подсказки. Внутренние вызовы без актора сохраняют 409.
- **Смена типа** (`POST /tasks/:id/type`) требует доступа «создаёт» к целевому типу; обязательных полей не требует (О9).
- **`GET /workflows/types`** отдаёт `config`, `creationForm` (эффективная форма опубликованного маршрута) и `viewer`; без `workflow.manage` — только видимые типы (О11). Мутации типов отвечают DTO типа.
- **`PATCH /workflows/types/:id/config`** — разделы заменяются целиком (без `.default()`: gotcha Zod 4), событие `workflow.type_updated` с полями `config.card` / `config.access` / `config.creation`. `creation` (#665) — одна связь «где создаётся»: `excludedProjectTypeIds`, `folderKindId`, `withoutProject`; её правка не ставит `customizedAt` (каталог продолжает получать ревизии), а системным письмам разрешена только эта секция.
- **`GET /tasks/:id` → `layout`** = `{hiddenBlocks, roleLabels, requiredKeys}` — собирает сервер из типа (работает и для невидимого зрителю типа).
- **Привязки атрибутов** — `PUT`/`DELETE /custom-fields/definitions/:id/bindings/:kind/:targetId` (`kind`: `process-type|project-type|node-kind`), идемпотентны, аудит `custom_field.bind` / `custom_field.unbind`, событие `custom_field.definition_changed {fields: ['bindings']}`; снятие разрешено всегда (значения не стираются, опубликованные маршруты толерантны), bind к архивному типу процесса — 422. Полный набор привязок — `PATCH /custom-fields/definitions/:id {bindings}`.
- **Каталог стадий** (`GET /tasks/stages`) не раскрывает типы, невидимые смотрящему (О11).
- **Подсказки имён статусов** — `GET /workflows/stage-names?category=task|letter&excludeWorkflowId=`: под `workflow.manage`, имена неархивных стадий системного каталога (по `code`) и опубликованных маршрутов, число маршрутов; warning-и имён — для пользовательских маршрутов; это подсказка редактора, не жёсткий справочник.
- **Смысл кнопки** — `intent: action | service` в DTO перехода и документе маршрута; `service` — пауза/отмена, не попадает в «Мои действия» (ADR-0026); умный дефолт `smartIntent`.

### Корреспонденция (#55)

- `GET /letters?box=new|incoming|outgoing&counterpartyId=&search=&cursor=` — курсор «(received_at,id) DESC» у «Новых», «(registered_at,id) DESC» у журналов; `box=new` без права `correspondence.register` — 403. Элемент списка несёт личный `viewed` (редизайн #56).
- `POST /letters` — multipart: поля `typeId`, `mainIndex`, файлы `files` (1–20); письмо и файлы атомарно.
- `POST /letters/:id/transitions/:transitionId` — общий движок; раздел окна `registration` (`letter-registration.schemas.ts`), пост-действие `assign_number`.
- `PATCH /letters/:id` — `.strict()`, реквизиты; незарегистрированное канцелярия заполняет по месту в карточке (редизайн #56), номер не меняется никогда, адресат — только до регистрации (`LETTER_NOT_EDITABLE` после), пустое тело — ошибка.
- `DELETE /letters/:id` — только «Новые» и только право регистрации (спам, Р12).
- `POST /letters/:id/view` — личный признак «просмотрено» (не бизнес-действие: без аудита и события), 204, идемпотентен.
- `POST /letters/:id/join` — состав беседы письма решает сервер; канцелярия может «начать обсуждение» и незарегистрированного (редизайн #56), остальные — только зарегистрированные.
- `POST /letters/:id/participants` — пригласить коллег в обсуждение (`{ userIds }`: массив 1–20): только `correspondence.register`, письмо в любом состоянии, идемпотентно; событие и аудит — те же, что у join.
- `GET /letters/resolvers` — держатели `correspondence.resolve` («Принимают решения»); литеральный путь объявлен ДО `/letters/:id`.
- Коды: `LETTER_REGISTRATION_INVALID` (`details {field, reason}` — подсветка поля), `LETTER_ALREADY_REGISTERED` (`details.regNumber`), `WORKFLOW_NUMBERING_NOT_CONFIGURED`.

- **Список задач, роль решающего (#433):** `GET /tasks?role=decider` —
  серверный срез «Ждут моего решения» (scope принудительно `all`); остальные
  значения `role` (`assignee`/`creator`/`coexecutor`/`observer`) — как раньше.

### Единые счётчики портала и передачи хода (#1416)

- **Пороги**: `COUNTER_THRESHOLDS` в `@nodus/contracts` (`TASK_DEADLINE_SOON_HOURS: 24`, `LETTER_DEADLINE_SOON_HOURS: 24`, `LETTER_NEW_STALE_HOURS: 24`, `PROJECT_MANUAL_STEP_STALE_HOURS: 24`; для сроков «скоро срок» — 1 рабочий день по Пн–Пт в поясе компании через `workdayDeadlineCutoff`, чтобы в пятницу уже были видны понедельничные сроки).
- **Задачи**: `GET /tasks/counters` возвращает `{ actionRequired, overdue, byRole, buckets }`; `POST /tasks/:id/view` — идемпотентная отметка личного просмотра задачи (204, для гашения точки наблюдателя `task_views`, без аудита).
- **Корреспонденция**: `GET /letters/counters` возвращает 4-уровневые бакеты `buckets`, `newBuckets`, `incomingBuckets`, `outgoingBuckets` и `overdue`; `POST /letters/:id/view` — идемпотентный `upsert` в `letter_views`.
- **Проекты**: `GET /projects/counters` возвращает `{ actionRequired, buckets }` (серый — созревшая ручная веха схемы ждёт нажатия руководства; красный — ждёт > 24ч от момента созревания; тихая точка — автосмена стадии до `project_views`); `POST /projects/:id/view` — идемпотентная отметка личного просмотра (`project_views`, 204); `GET /projects?actionRequired=true` — срез проектов с созревшей ручной вехой.
- **События проектов**: `project.stage_changed` расширен полями `automation`, `projectName`, `managerId`, `assistantIds`, `awaitingUserIds`; добавлено событие `project.holders_changed` (realtime-инвалидация счётчиков проектов при смене держателей или ручного действия).
