# Модуль home — корпоративный сайт-дашборд и BI-конструктор Главной (#100, #1201, #1466)

Ядровой модуль (не отключается фичефлагом — Главная есть всегда, I10; ADR-0058).
Хранит версионированный JSON-документ раскладки и виджетов по ключу `(scope, scope_id)`,
использует глобальный `DashboardEngineModule` и исполняет декларативные BI-запросы
виджетов через кросс-модульный реестр `DashboardSourceRegistry` (`DiscoveryService`),
не импортируя чужие сервисы и таблицы (I3/I6).

## Маршруты (`/api/v1/home`)

| Маршрут                       | Право         | Назначение                                                                                                                                                                                                                               |
| ----------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /dashboard`              | Авторизован   | Текущий документ `('home', 'default')` или системный пресет (`revision: 0`) и подписанные URL `mediaUrls`                                                                                                                                |
| `PUT /dashboard`              | `home.manage` | Сохранение раскладки с `Idempotency-Key`, проверкой `expectedRevision` (`409`), синхронизацией вложений медиа, аудитом и событием `home.dashboard_updated`                                                                               |
| `POST /dashboard/reset`       | `home.manage` | Сброс раскладки к системному пресету с инкрементом ревизии и событием `home.dashboard_updated`                                                                                                                                           |
| `POST /dashboard/export.xlsx` | Авторизован   | Потоковая серверная выгрузка дашборда Главной или одного виджета (`widgetId`) в книгу Excel `.xlsx` с лимитом конкурентности (≤ 3 на инстанс / ≤ 1 на сотрудника), rate-limit (≤ 8/мин) и аудитом `report.export_xlsx`                   |
| `POST /media`                 | `home.manage` | Загрузка изображения для медиа-виджета Главной (`multipart`: поле `size` до `file`, `Idempotency-Key`, аудит `home.media_upload`); работает независимо от фичефлага `reports`                                                            |
| `GET /sources`                | Авторизован   | Включённые BI-источники, доступные метрики и открытые корпоративные каналы новостей                                                                                                                                                      |
| `GET /builder/schema`         | Авторизован   | Схема сущностей, полей и агрегаций для No-Code BI-конструктора                                                                                                                                                                           |
| `POST /widgets/query`         | Авторизован   | Вычисление одного BI-виджета от имени `actor` строго в рамках его прав и видимости (I8) с поддержкой кросс-фильтров (`filters`, включая `departmentId` и `weekStart`); 10-секундный per-actor кэш + singleflight с epoch-защитой (#1431) |
| `POST /widgets/drilldown`     | Авторизован   | Список записей за точкой/сектором/ячейкой виджета (Drill-down) строго в рамках прав и видимости смотрящего (RLS)                                                                                                                         |
| `GET /summary`                | Авторизован   | Прежний агрегат витрины (обратная совместимость)                                                                                                                                                                                         |

## Доступ к медиа-файлам (`HomeMediaFileAccessContributor`)

- `HomeMediaFileAccessContributor` (`home-media-file-access.provider.ts`, `fileAccessContext = 'home_media'`)
  живёт в ядровом `HomeModule`, проверяет привязки `report_files` с `ownerScope = 'home'`,
  `ownerId = 'default'` и сверяет наличие файла в актуальном документе `dashboards('home', 'default')`
  (для автора загрузки файл доступен до сохранения страницы). Фоновый BullMQ sweeper
  `HomeMediaOrphanSweeperJob` периодически удаляет неиспользуемые привязки старше grace-окна,
  а `ReportFilesPurgedHandler` очищает привязки при `file.purged`. Это позволяет медиа-виджетам
  Главной безопасно работать даже при выключенном модуле `reports` (I10).

## Провайдеры источников (`DashboardSourceRegistry`, 12 доменов)

Каждый доменный модуль-владелец регистрирует своего провайдера с instance-маркером `dashboardSourceKind`:

- `tasks` (`tasks/dashboard/tasks-dashboard.provider.ts`) — задачи, закрытые трудозатраты (`method='manual'` ∪ `endedAt != null`), переработки сверх `8 ч × workRate`, топ проектов по задачам/часам; фильтр видимости `visibleTasksWhere` + видимые типы `ProcessCatalogReader`.
- `projects` (`projects/dashboard/projects-dashboard.provider.ts`) — проекты по статусам/типам/портфелям, доля выданных папок, конструктор и drill-down; открытые ∪ участие ∪ `project.view_secret`.
- `correspondence` (`correspondence/dashboard/correspondence-dashboard.provider.ts`) — входящие, исходящие, «Новые» (`correspondence.register`), просрочки, динамика; фильтр конфиденциальности и `deletedAt: null`.
- `directory` (`directory/dashboard/directory-dashboard.provider.ts`) — штат, удалённые, подразделения, ближайшие дни рождения по поясу компании без раскрытия года рождения (#342).
- `absences` (`absences/dashboard/absences-dashboard.provider.ts`) — «Кого нет сегодня» и причины поверх `AbsencesQueryService.current(actor)` (с маскировкой приватных причин #1097).
- `chat` (`chat/dashboard/chat-dashboard.provider.ts`) — только открытые общие каналы (`type='project_channel'`, `projectId=null`, `visibility='open'`) и их корневые текстовые публикации (`deletedAt=null, obliterated=false, threadRootId=null`).
- `crm` (`crm/dashboard/crm-dashboard.provider.ts`) — контрагенты (`counterparties`), конструктор и drill-down с учётом прав видимости.
- `files` (`files/dashboard/files-dashboard.provider.ts`) — файлы и объём хранилища (`file_objects`, `mimeGroup`) с проверкой доступа.
- `kb` (`kb/dashboard/kb-dashboard.provider.ts`) — статьи Базы знаний (`kb_pages`) по статусам и разделам строго в рамках видимости пространств `KbAccessService`.
- `registries` (`registries/dashboard/registries-dashboard.provider.ts`) — агрегации, Pivot, мини-таблицы и drill-down по строкам операционных реестров (`registry_rows`) строго в рамках видимых актёру реестров.
- `workflows` (`workflows/dashboard/workflows-dashboard.provider.ts`) — переходы маршрутов и SLA (`transition_records`) по доступным задачам, письмам и проектам.
- `calendar` (`calendar/dashboard/calendar-dashboard.provider.ts`) — виджет «Сегодня в календаре» (`calendar_today`): до 5 ближайших встреч (без `declined`) и срочных броней дня, счётчики непринятых приглашений и активных броней (#471).

## События и ошибки

- Событие `home.dashboard_updated` (`HOME_BROADCAST_EVENTS`, без `audience`) — рассылается gateway в `presence`, клиенты обновляют кэш Главной без F5.
- Подписчик `HomeWidgetCacheInvalidatorHandler` (`events/home-widget-cache-invalidator.handler.ts`, #1431, #1466) — мгновенно сбрасывает 10-секундный кэш BI-виджетов (`DashboardQueryEngineService`) при событиях `project.*` (`created`, `updated`, `participants_changed`, `roster_synced`), `task.*` (`updated`, `participants_changed`, `assigned`, `type_changed`, `deleted`), `correspondence.*` (`letter_updated`, `letter_participants_changed`, `letter_deleted`), `workflow.*` (`type_updated`, `type_archived`, `published`), `directory.*` (`user_updated/deactivated/activated/deleted`, `department_updated/deleted`, `role_deleted/permissions_changed/members_changed/access_changed`), `absence.*` (`created`, `updated`, `deleted`), `report.*` (`updated`, `deleted`, `access_changed`), `kb.*` (`space_updated`, `space_access_changed`, `space_archived`, `space_restored`), `chat.*` (`conversation_updated`, `conversation_deleted`, `message_deleted`), `file.*` (`trashed`, `purged`), `registry.*` (`updated`, `archived`), `calendar.*` (`event_changed`, `rsvp_changed`) и `resource.booking_*` (`created`, `updated`, `status_changed`, `cancelled`). Инвариант порядка в `AppModule`: `HomeModule` импортируется последним, чтобы сброс кэша виджетов срабатывал строго после доменных обработчиков сброса кэшей прав.
- Ошибка `409 HOME_DASHBOARD_REVISION_CONFLICT` (`details.currentRevision`) — конкурентное сохранение устаревшей ревизии.
