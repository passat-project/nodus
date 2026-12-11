# Модуль home — корпоративный сайт-дашборд и BI-конструктор Главной (#100, #1201)

Ядровой модуль (не отключается фичефлагом — Главная есть всегда, I10; ADR-0058).
Хранит версионированный JSON-документ раскладки и виджетов по ключу `(scope, scope_id)`
и исполняет декларативные BI-запросы виджетов через кросс-модульный реестр
`DashboardSourceRegistry` (`DiscoveryService`), не импортируя чужие сервисы и таблицы (I3/I6).

## Маршруты (`/api/v1/home`)

| Маршрут                 | Право         | Назначение                                                                                                                                                                                                                               |
| ----------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /dashboard`        | Авторизован   | Текущий документ `('home', 'default')` или системный пресет (`revision: 0`)                                                                                                                                                              |
| `PUT /dashboard`        | `home.manage` | Сохранение раскладки с `Idempotency-Key`, проверкой `expectedRevision` (`409`), аудитом и событием `home.dashboard_updated`                                                                                                              |
| `POST /dashboard/reset` | `home.manage` | Сброс раскладки к системному пресету с инкрементом ревизии и событием `home.dashboard_updated`                                                                                                                                           |
| `GET /sources`          | Авторизован   | Включённые BI-источники, доступные метрики и открытые корпоративные каналы новостей                                                                                                                                                      |
| `POST /widgets/query`   | Авторизован   | Вычисление одного BI-виджета от имени `actor` строго в рамках его прав и видимости (I8) с поддержкой кросс-фильтров (`filters`, включая `departmentId` и `weekStart`); 10-секундный per-actor кэш + singleflight с epoch-защитой (#1431) |
| `GET /summary`          | Авторизован   | Прежний агрегат витрины (обратная совместимость)                                                                                                                                                                                         |

## Провайдеры источников (`DashboardSourceRegistry`)

Каждый доменный модуль-владелец регистрирует своего провайдера с instance-маркером `dashboardSourceKind`:

- `tasks` (`tasks/dashboard/tasks-dashboard.provider.ts`) — задачи, закрытые трудозатраты (`method='manual'` ∪ `endedAt != null`), переработки сверх `8 ч × workRate`, топ проектов по задачам/часам; фильтр видимости `visibleTasksWhere` + видимые типы `ProcessCatalogReader`.
- `projects` (`projects/dashboard/projects-dashboard.provider.ts`) — проекты по статусам/типам/портфелям; открытые ∪ участие ∪ `project.view_secret`.
- `correspondence` (`correspondence/dashboard/correspondence-dashboard.provider.ts`) — входящие, исходящие, «Новые» (`correspondence.register`), просрочки, динамика; фильтр конфиденциальности и `deletedAt: null`.
- `directory` (`directory/dashboard/directory-dashboard.provider.ts`) — штат, удалённые, подразделения, ближайшие дни рождения по поясу компании без раскрытия года рождения (#342).
- `absences` (`absences/dashboard/absences-dashboard.provider.ts`) — «Кого нет сегодня» и причины поверх `AbsencesQueryService.current(actor)` (с маскировкой приватных причин #1097).
- `chat` (`chat/dashboard/chat-dashboard.provider.ts`) — только открытые общие каналы (`type='project_channel'`, `projectId=null`, `visibility='open'`) и их корневые текстовые публикации (`deletedAt=null, obliterated=false, threadRootId=null`).

## События и ошибки

- Событие `home.dashboard_updated` (`HOME_BROADCAST_EVENTS`, без `audience`) — рассылается gateway в `presence`, клиенты обновляют кэш Главной без F5.
- Подписчик `HomeWidgetCacheInvalidatorHandler` (`events/home-widget-cache-invalidator.handler.ts`, #1431) — мгновенно сбрасывает 10-секундный кэш BI-виджетов Главной при событиях `project.*`, `directory.*` и `absence.*`.
- Ошибка `409 HOME_DASHBOARD_REVISION_CONFLICT` (`details.currentRevision`) — конкурентное сохранение устаревшей ревизии.
