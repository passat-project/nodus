# Модуль custom-fields (ядро)

Реестр **атрибутов** портала (M10, ADR-0029 + дополнение #631): одно определение на весь портал — много мест использования. В интерфейсе термин «Атрибуты»; в коде и API — `custom field` / `customFields`: ключи таблиц и контрактов не переименовываются.

Модуль ядра без feature flag (modules.md): атрибуты нужны карточкам, фильтрам и окнам переходов задач, а те уже под флагом `tasks`.

## Что здесь, а что — нет

- **Здесь:** определения (тип, настройки, умолчание, номер, порядок), их CRUD, привязки «Где используется» (`field_bindings`: типы задач/писем, типы проектов, виды папок), глобальные переменные (`company_values`), порт `CUSTOM_FIELD_REGISTRY` для модулей-владельцев сущностей.
- **Не здесь:** значения. Они живут в JSONB-колонке сущности-владельца (`tasks.custom_fields`, `letters`, `projects`, `project_nodes`, `counterparties`, `users` — атрибуты сотрудников #814) по id определения. Чужих таблиц модуль не читает и не пишет (I3): «сколько записей заполнено» и уборку значений после удаления выполняет владелец — через порты `CUSTOM_FIELD_VALUES_READER` (задачи), `LETTER_FIELD_VALUES_READER` (письма), `COUNTERPARTY_FIELD_VALUES_READER` (контрагенты), `PROJECT_FIELD_USAGE_READER` (проекты/папки), `EMPLOYEE_FIELD_VALUES_READER` (сотрудники) и обработчики события `custom_field.definition_changed` (`change='deleted'`, безусловно — каждый чистит свою таблицу, идемпотентно).

## Модель (#631)

- **Одно определение на портал**: имени уникально глобально (`lower(btrim(name))`, выраженный уникальный индекс; проверка под `pg_advisory_xact_lock(431, 0)`); областей `scope` и глобального `hidden` больше нет — видимость регулирует слот формы места (О2). Дубль имени — 409 `CUSTOM_FIELD_NAME_TAKEN` с `details.suggestion {definitionId, name}` («открыть существующий»).
- **Номер** `number Int @unique` — внутренний адрес атрибута (формулы #632), выдаётся из sequence `field_definitions_number_seq`, не переиспользуется, в интерфейсе не показывается. Ключи значений и `cf.<id>` в маршрутах остаются UUID (О1).
- **Привязки** `field_bindings (definition, target_kind, target_id)`: `process_type` (живой, задачи и письма любых категорий), `project_type` (включая архивные), `node_kind` (включая архивные — формы архивных видов живут). Слот формы вида/типа — та же привязка: запись формы добавляет привязку нового слота и снимает только снятый слот (`syncPlaceBindings`), пикер «Где используется» пишет ту же таблицу точечными PUT/DELETE. Привязка без слота законна — миграция сеет системные поля на все места, диалог привязывает без слота; запись формы такие привязки не сносит (#646).
- **Глобальные переменные** `isCompany`: привязок и значений у записей не имеют (422), значение — одна строка `company_values` (PK = определение), грамматика — тип определения; чтение — всем аутентифицированным в DTO (`companyValue`), запись — `custom_field.manage` (PUT `…/company-value`, null — очистить; событие `fields:['companyValue']`).
- **Карточка сотрудника** `bindings.employeeCard` (#814): шестой модуль реестра — не отдельный вид атрибута, а место использования внутри `bindings` (последняя галочка «Где используется», без цели). Атрибут появляется у всех сотрудников; значение у каждого своё и вводится вручную (автоподстановки из карточки в задачу нет). Один атрибут может стоять и в карточке, и в типах/видах — значения независимы. Взаимоисключающ с `isCompany` (CHECK `field_definitions_employee_company_check` миграции `20261204090000_employee_custom_fields`, колонка переименована `20261204100000_employee_card_usage`); счётчику недоступен — 422 `VALIDATION_FAILED` с `details.reason='employee_counter'`; вместе с глобальной — 422 `CUSTOM_FIELD_BINDING_INVALID` (`reason:'employee_company'`). Механики мест-записей (умолчание, отчёты, формулы привязок, нумерация) разрешены и относятся к местам-записям: карточка их не исполняет, но и не прячет — секции окна видны всегда (скрытие меняло высоту окна и «прыгало» под курсором, решение 01.12.2026); высота окна атрибута закреплена. `employeeCard` меняется PATCH-ом вместе с полным набором `bindings`. Значения — `users.custom_fields` JSONB, права: свои значения — `PATCH /directory/users/me` (любой сотрудник), чужие — `directory.manage`; чтение — `directory.read` (значения видят все, пустые — «Не задано»); новых прав нет (#816 — области HR). Порт `definitions({})` (публичный реестр для модулей: маршруты, формы, формулы, реестры «всего портала») employee-only атрибуты НЕ отдаёт, а `employeeCard + место-запись` отдаёт как обычный; значения валидируются приватным `allDefinitions` — иначе PATCH получал бы `unknown`. HTTP-список `GET /definitions` — админский реестр атрибутов: он отдаёт employee-only всем авторизованным (метаданные не секрет — значения по В4 видны всем), фильтр `module=employee` работает по той же колонке.
- **Удаление всегда разрешено** (В4): окно последствий показывает usage-агрегат `{values{task,letter,counterparty,project,node,employee}, forms, workflows, bindings, companyValue}`. `employee` — карточки сотрудников с значением (считает directory через порт, все статусы включая уволенных/приглашённых). `forms` — слоты в формах создания процессов (включая непубликуемые черновики, `draft: true`), формах типов проектов и видах папок; значения считаются по всем записям, включая мягко удалённые (уборка стирает и их). Опубликованные маршруты с `cf.<id>` продолжают работать (толерантность unknown-ключа), повторная публикация — `custom_field_unknown`. Значения контрагентов считает и чистит crm через свои порт/обработчик (#646) — колонка `counterparties.custom_fields` переписывается миграцией #631, хотя пути записи появятся в Н2.
- Потолок портала 1000 (`CUSTOM_FIELD_LIMITS.portal`, техническая страховка, Р12); продуктового лимита нет (В7).

## Типы (19 в 13 семействах интерфейса)

`text` · `long_text` · `number` (точность 0–6) · `money` (сумма + валюта системного справочника `currency`) · `date` · `datetime` · `duration` (минуты, показ «ч:мм») · `bool` · `enum` · `multienum` (справочник `dictionaries`, варианты с цветами — Р6) · `user` · `users` · `department` · `project` · `counterparty` (порт CRM) · **`task` · `letter` · `node`** (ссылки на записи, Р5) · `link` (URL `http(s)://` или путь `\\сервер\…`).

Смена типа — только расширяющая: `text → long_text`, `enum → multienum`, `user → users` (409 `CUSTOM_FIELD_TYPE_CHANGE_INCOMPATIBLE`). Скаляр читается как массив (`readCustomFieldValue`), данные не переписываются.

Ссылки-записи (`task`/`letter`/`node`) проверяются на видимость актёру через порты владельцев: `TASK_REF_READER` (существует, не удалена; конфиденциальная — участник), `LETTER_REF_READER` (круг доступа #461), `NODE_REF_READER` (проект узла видим актёру). Скрытая цель = несуществующая (без оракула секретности). Читатель без доступа видит имя `null` («нет доступа»), удалённая цель — `name: null, archived: true` («запись удалена», значение не инвалидируется).

## Порт реестра (ADR-0012)

```ts
CUSTOM_FIELD_REGISTRY: CustomFieldRegistry {
  definitions({ target? }, tx?)                       // target {kind: process_type|project_type|node_kind, id} — место сущности; {kind:'employee'} — все атрибуты сотрудников (#814); без target — реестр записей БЕЗ employee
  prepareCreate({ input, authorId, actor, target? }, tx?)   // умолчания + ввод (ввод важнее) + проверка
  prepareUpdate({ current, patch, actor, target? }, tx?)    // null удаляет ключ; запись вне места — not_in_type; employee — только с target {kind:'employee'}
  refs(values, actor, tx?) / refsMany(valuesList, actor, tx?)  // имена/аватары/архивность/цвета для DTO
  syncPlaceBindings(target, fieldIds, tx?)            // слот формы места = привязка (project_type|node_kind; employee не место)
}
```

Владелец сущности не собирает zod-схемы и не ходит в справочники сам: единственная точка динамической валидации — порт (I7). Отказ — `422 CUSTOM_FIELD_VALUE_INVALID` с `details.issues[] = {fieldId, reason: unknown|invalid|not_found|inactive|not_in_type, message}`. Со `target` порт работает только с привязанными к месту определениями: умолчания не «протекают» в чужое место, запись значения непривязанного атрибута отвергается `not_in_type` (очистка `null` разрешена всегда), неизвестный ключ остаётся `unknown`. Target-less вызов (старые потребители) атрибуты сотрудников не видит — запись такого ключа получает `not_in_type`; значения карточки сотрудника идут только с `{kind:'employee'}` (directory).

Ссылки проверяются пачками через порты владельцев данных: `USER_PROFILE_READER`, `ORG_STRUCTURE_READER`, `DICTIONARY_READER`, `COUNTERPARTY_READER`, `PROJECT_READER`, `TASK_REF_READER`, `LETTER_REF_READER`, `NODE_REF_READER`. Умолчание со ссылкой, ставшей неактивной, тихо пропускается с warn в лог — создание сущности не ломается.

## Системные поля (Р9)

`SYSTEM_FIELD_IDS` (contracts, uuidv5 — одинаковые id во всех средах): `projectCode` «Шифр» (text), `projectClient` «Заказчик» (counterparty), `nodeCode` «Код» (text). Сеются миграцией 20261111000000 с поглощением одноимённых того же типа и переносом значений из колонок `projects.code/client_id`, `project_nodes.code`; колонки заморожены (не читаются, удаляются отдельным chore). События `project.created/updated` несут `code/clientId` как производные из `customFields`. Посевные — обычные атрибуты: администратор может удалить их (окно покажет последствия).

## Эндпоинты (`/api/v1/custom-fields`)

| Маршрут                                            | Права                                                                                 | Назначение                                                                                                                                                                                                |
| -------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /definitions?module=`                         | auth                                                                                  | Реестр портала (массив, без курсора — О9: потолок 1000); `module`: task/letter (привязка к живому типу категории), project, node, company, employee (#814)                                                |
| `POST /definitions`                                | `custom_field.manage` (+ `dictionary.manage` для списка)                              | 201; 409 дубль имени (с suggestion)/потолок; 404 неизвестная цель привязки, 422 архивный тип процесса; `bindings` сразу (включая `employeeCard`); карточка сотрудника + счётчик — 422, + глобальная — 422 |
| `PUT /definitions/order`                           | `custom_field.manage`                                                                 | `ids` = ровно все атрибуты портала, иначе 409 `CONFLICT`                                                                                                                                                  |
| `GET /definitions/:id/usage`                       | `custom_field.manage`                                                                 | Агрегат последствий удаления (Р8), `bindings.employeeCard` и `values.employee`                                                                                                                            |
| `PUT /definitions/:id/bindings/:kind/:targetId`    | `custom_field.manage`                                                                 | Привязка (kind: process-type/project-type/node-kind), идемпотентна; 404 неизвестная цель, 422 архивный тип процесса; employeeCard-атрибуту разрешена                                                      |
| `DELETE /definitions/:id/bindings/:kind/:targetId` | `custom_field.manage`                                                                 | Снятие привязки — всегда разрешено (О3), идемпотентно                                                                                                                                                     |
| `PUT /definitions/:id/company-value`               | `custom_field.manage`                                                                 | Значение глобальной (null — очистить); не-глобальному — 422                                                                                                                                               |
| `PATCH /definitions/:id`                           | `custom_field.manage` (+ `dictionary.manage` при смене `dictionaryId`/типа на список) | 200; 409 тип/имя; 422 форма настроек; `bindings` — замена целиком, `employeeCard` меняется вместе с ним; карточка + счётчик/глобальная — 422                                                              |
| `DELETE /definitions/:id`                          | `custom_field.manage`                                                                 | 204 всегда (В4); значения стирают владельцы по событию                                                                                                                                                    |

Правила: `sortOrder = max+1` при создании; `reorder` — по всем атрибутам портала; порядок выдачи `(sort_order, id)`.

Списковые операции (#604, I8): создание атрибута `enum`/`multienum` или смена `settings.dictionaryId` требует `dictionary.manage` — сервер не полагается на блокировку UI #491 (403 `FORBIDDEN`, проверка до существования словаря). Правка имени/подсказки/умолчания уже созданного списка доступна с одним `custom_field.manage`.

## Счётчики номеров (#630, модель v3)

Счётчик — тип атрибута `counter`; правило 1:1 с определением (`number_series`, порт `NUMBER_SERIES_STORE`). Правило: условия «Вести счёт отдельно для» (0–3 реальные записи: папка вида, проект, портфель, тип проекта, родительская задача, значение поля, свой тип), период, шаблон, старт и шаг. «При создании» — флаг привязки `field_bindings.number_on_create`, а не правила.

- `NumberIssueService` (`NUMBER_ISSUE`) — движок: `plan` проверяет ВСЕ номера действия до выдачи (нет места — 409 `NUMBER_CONTAINER_MISSING`, пустая вставка — 409 `NUMBER_SEGMENT_EMPTY`), `planOnCreate` фильтрует типы и уже заполненные поля; выдача — в транзакции действия, журнал `number_assignments` помнит счёт, способ и подпись кнопки.
- **Вставки печатаются по типу поля** (AUD-010, `number-insertion.ts`; одна функция у выдачи номера, превью и «Выдать существующим»): текст — как есть, число и длительность — строка числа, список — код варианта (без кода — подпись, как формулы). Внутренний id (UUID варианта, ссылки) и `[object Object]` в номер не попадают, в т.ч. из источника «Компания». Закрытый список печатных типов — общий с интерфейсом и демо-моками (`@nodus/contracts`: `NUMBER_INSERTION_FIELD_TYPES`, `unsupportedNumberInsertions`, `numberInsertionText`) — одна грамматика, без расхождения мока с сервером (ADR-0001). Типы без печатного вида (ссылки на записи, деньги, даты, флаги, составные, «несколько значений») в правило не сохраняются — 422 `NUMBER_SEGMENT_UNSUPPORTED` с `details.segments`; уже сохранённое правило с такой вставкой выдаётся как с обычной пустой вставкой: 409 `NUMBER_SEGMENT_EMPTY`, после подтверждения — номер без сегмента.
- Носители (`NUMBER_HOST_REGISTRY`, DiscoveryService): задача (`TaskNumberHostProvider`), проект и папка (`ProjectNumberHostProvider`) — место, значения источников, имена/пути и запись номера. Чужие таблицы модуль атрибутов не читает (I3).
- Номера не переиспользуются: откат транзакции не сдвигает счётчик; повтор кнопки/перенос номер не меняют; ручная запись значения — 422 `NUMBER_CELL_IMMUTABLE`, в теле создания counter отбрасывается молча.
- API (`/api/v1/custom-fields`): `POST numbering/coverage`, `POST numbering/preview`, `GET definitions/:id/numbering/counts`, `PUT definitions/:id/numbering/next` (только вперёд, 409 `NUMBER_NEXT_BACKWARDS`), `POST definitions/:id/numbering/backfill/preview`, `POST definitions/:id/numbering/backfill` (409 `NUMBER_BACKFILL_STALE`), `GET numbering/host/:kind/:id`. Права — `custom_field.manage`, кроме номеров записи (видимость записи).

## События (outbox, I9)

`custom_field.definition_changed {definitionId, change: created|updated|deleted|reordered, fields?}` — каталожное (gateway рассылает в presence-комнату): клиенты инвалидируют реестр, блок «Атрибуты» карточек и подписи вариантов. `fields` содержит `bindings`/`companyValue` при их изменении.

Значение атрибута в отдельном событии не ездит: изменение — в событии сущности (`task.updated` / `project.node_updated` c `customFieldChanges[{fieldId, from, to}]`, ≤ 50, `long_text` обрезан до 500, ключи `cf.<id>` в `fields`).

**Уборка значений удалённого атрибута**: обработчики-владельцы — `CustomFieldValuesCleanupHandler` (задачи), `LetterFieldValuesCleanupHandler` (письма), `CounterpartyFieldValuesCleanupHandler` (контрагенты, #646), `ProjectFieldValuesCleanupHandler` (проекты и папки; дополнительно убирает слоты из форм типов проектов и видов папок и эмитит `project.type_changed` / `project.node_kind_changed`), `EmployeeFieldValuesCleanupHandler` (карточки сотрудников, #814: `users.custom_fields - key` пачками 500). Все чистят безусловно по `definitionId` (без областей, идемпотентно). Имена классов обработчиков уникальны: диспетчер различает их по имени класса (gotcha backend.md).

## Умолчания (Р5)

`{kind:'static', value}` или `{kind:'author_department'}` (только тип `department`). Подставляются при создании сущности на всех путях создания; явное значение важнее. «Подразделение автора» — снимок на момент создания, при переводе сотрудника не пересчитывается. Умолчания-ссылки на записи (`project`/`task`/`letter`/`node`) не принимаются: у умолчаний нет актёра видимости.

## Известные ограничения

- `reportIndexed` только запоминается: материализация — по триггеру (Н4). DDL из рантайма не делаем (дрейф схемы, права на DDL).
- Цвета вариантов (`dictionary_items.color`) красят чипы значений; раскраска строк/ячеек видов — #435/#636.
- Фильтры по значениям — клиентские (Р8): серверный `filter[cf.<id>]` — #435; у писем/проектов фильтров атрибутов пока нет (N1, #435).
- Формулы (#632) читают глобальные значения и карту номер→id реестра; «переменные, меняемые кнопками» — #634.
- Инвариант формульной ячейки (#660, 07.11): если у атрибута есть формула — своя (`formula_cells`) или привязки (`field_bindings.default_formula`) — значение пишет только она. Ручная запись — 422 `FORMULA_CELL_LOCKED` (порт `lockedFieldIds`); реестр нормализует дефис-маркер «пусто» (—, –, ‐…) в null при записи; формулы привязок сохраняются и телом `bindingFormulas` POST/PATCH определений (`FormulaBindingService.applyWithinTx`).
- «Строка реестра» как тип значения и `registry_kind` в привязках — #636.
- **Путь-ссылка (`link`) — грамматика `parseUncPath`**: сервер/папка `\\server\share` (пробелы в имени папки допустимы), без `..`, NUL, управляющих символов и имён устройств; в браузере путь копируется, в десктопе открывается командами моста `open_unc_path`/`reveal_unc_path` (#558). Allowlist — «Настройки портала → Файловые серверы»; Rust повторно проверяет грамматику, канонизирует цель (симлинк/junction наружу отвергается) и запрещает запуск `.exe`/`.lnk` и подобных — для них только «Показать в папке». Граница доверия — origin портала (ADR-0019): список передаёт веб, это политика администратора, а не защита от скомпрометированного портала. Путь в командную строку не склеивается: `open_path`/`reveal_item_in_dir` получают его отдельным аргументом.
