# views — универсальные фильтры, сохранённые настройки списков и выгрузка CSV (#435, #1319)

Модуль платформы (фичефлага нет): «фильтр / вид» — СОХРАНЁННАЯ НАСТРОЙКА списка, не
отдельная сущность данных и не раздел навигации. Условия фильтра — рекурсивное AST-дерево
`FilterGroup` до 2 уровней вложенности с логикой `AND / OR` и поддержкой легаси-предикатов
`ConditionPredicate[]` (`packages/contracts/src/lists/filter-query.schemas.ts`, `list-view.schemas.ts`).

Оценка фильтров выполняется модулем-владельцем сущности в одном из двух контуров:

- **Контур А (SQL, `core/lists/filter-tree-sql.ts` + `filter-tree-cf-sql.ts`):** `task`, `letter`, `project`, `folder`, `registry_row`, `employee`, `counterparty`.
- **Контур Б (пост-масочный in-memory, `core/lists/filter-tree-eval.ts`):** `absence`, `meeting`, `resource_booking` — строго ПОСЛЕ маскировки приватных полей (I-F4, без оракула).

## Что внутри

- `saved-views.repository.ts` / `saved-views.service.ts` — таблица `saved_views`, четыре уровня
  (`personal` / `project` / `type_default` / `company`) и четыре рамки (`journal` / `project` /
  `type_default` / `registry`). Уровень `company` создаётся/меняется/удаляется строго с ролью
  `SystemRole.ADMIN` (проверка через `ROLE_MEMBERSHIP_READER.effectiveRoles`, который учитывает
  активный «Режим администратора» #2018) и виден всем сотрудникам портала. Колонка `view_key` добавлена миграцией `20261231100000_universal_filters_core`,
  а `filterTree`, `includeColumns` и опциональный `taskScope` (`'mine' | 'all'`, #1962) хранятся
  внутри JSONB-колонки `config_json`. В списке задач поддержана колонка и фильтр `awaiting`
  («Ожидает решения», #2018 — без серверной сортировки/группировки, включая CSV-выгрузку).
- `filter-defaults.service.ts` — таблицы `user_filter_prefs` (личные видимые поля `visible_fields_json`,
  закрепление скрепкой `pinned_view_id`/`pinned_builtin_id` и эпохи `pinned_epoch`/`fields_epoch`)
  и `company_filter_defaults` (дефолты компании по `view_key`, команда «Применить для всех»,
  инкремент `defaults_epoch`/`fields_epoch`, публикация outbox-события `views.company_filters_changed`).
  В журнале «Задачи» поддерживаются отдельные per-type ключи поверхности
  `tasks.list.type.<typeId>` и `tasks.kanban.type.<typeId>` (#1925) с независимым закреплением
  и набором колонок / полей карточек (включая `VIEW_UI_FIELD_KEYS` в `SavedView.columns`, при
  сохранении строго серверного `listExportColumnSchema` в CSV-выгрузке).
  Внутримодульные FK на `saved_views(id)` настроены с `ON DELETE SET NULL`.
- `views-ports.module.ts` — экспортирует порты `SAVED_VIEW_READER`, `FILTER_ACTOR_RESOLVER`
  (`core/ports/filter-actor-resolver.provider.ts` — батчевый резолв `ActorToken`: `me`, `user`,
  `department` с подотделами, `department_head`, `role`) и `ROLE_MEMBERSHIP_READER` без циклов DI.
- `list-export.service.ts` + `list-export.helper.ts` + `views-export.queue/worker.ts` — потоковая
  CSV-выгрузка «как на экране» во временный файл на диске (контроль `csvMaxRows` и лимита размера,
  поддержка `filterTree`, `viewId` и опционального `search` 1..128 символов — как синхронно, так и
  в фоновой очереди через `__search`, #1970): до `LIST_VIEW_LIMITS.csvSyncRows` (1000) строк — файл
  сразу, больше — BullMQ-очередь `views-export` (4xx-ошибки завершаются без ретраев).
- `list-export-source.port.ts` — реализации источников в модулях `tasks`, `correspondence`,
  `projects` (`folder`), `registries`.

## Контракты

- `GET /views/workspace?viewKey=&entity=[&projectId=&registryId=]` — единый снимок рабочего
  пространства фильтров (`viewKey`, `entity`, `views`, `effectivePin`, `effectiveVisibleFields`,
  `companyDefaultsMeta`, `canManageCompanyDefaults`).
- `PUT /views/prefs/:viewKey` — обновление личных `visibleFields` и/или `pinned` (скрепка).
- `POST /views/company-defaults/apply` — команда администратора «Применить для всех»
  (`viewKey`, `entity`, `applyDefaultFilter`, `defaultViewId`/`defaultBuiltinId`,
  `applyVisibleFields`, `visibleFields`), проверка совместимости `scopeKind='journal'` и
  `viewKey` (`isCompanyViewCompatibleWithViewKey`), инкремент эпох и outbox-событие
  `views.company_filters_changed`.
- `GET /views` / `GET /views/:id` / `POST /views` / `PATCH /views/:id` / `DELETE /views/:id` —
  CRUD сохранённых фильтров/видов с fail-closed проверкой видимости (404 без оракула).
- `POST /views/export` / `GET /views/export/:id` — синхронный и фоновый экспорт CSV.

## Правила

- Outbox-событие `views.company_filters_changed` (I9, payload `{ viewKey, entity, kind: 'filter' | 'defaults' }`)
  рассылается подключённым клиентам через `apps/gateway` без приватных данных, чтобы фронт
  таргетированно обновил кэш `GET /views/workspace` без перезагрузки страницы.
- Мутации пишутся в аудит (`saved_view.create/update/delete/export`, `views.prefs.update`,
  `views.company_defaults.apply`).
- Все запросы списков валидируют `filterTree` (глубина ≤ 2, правил ≤ 20, UTF-8 ≤ 4 096 байт)
  и проверяют `FILTER_ACTOR_RESOLVER` с приведением `me` к текущему пользователю.
- CSV: UTF-8 с BOM, разделитель `;`, CRLF, кавычки RFC 4180 (`core/lists/list-csv.ts`).
- Видимость экспорта — снимок прав автора на момент заказа (`list_exports.actor_json`).
