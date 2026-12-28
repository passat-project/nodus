# Модуль `calendar`

Единый модуль календаря портала (#470, #471, эпик #475, ADR-0067): реализует **встречи и события компании** (`/api/v1/calendar/*`, вкладка «Календарь») и **ресурсы компании** (`/api/v1/resources/*`, вкладка «Ресурсы»). Не-ядровой модуль за фичефлагом `calendar` (I10).

## Контракты (`@nodus/contracts`)

- `calendar/meeting.schemas.ts`, `calendar/meeting-query.schemas.ts`, `calendar/calendar-counters.schemas.ts` — встречи, RSVP (`pending | accepted | tentative | declined`), приватность (`default | private`), мульти-привязка ресурсов (1..10), проверка занятости с отсутствиями, слои дедлайнов задач и дней рождения, общий чат серии (`POST /calendar/events/:id/chat`), единые 4-уровневые счётчики (`GET /calendar/counters`), очередь приглашений (`GET /calendar/invitations`) и очередь заявок на ресурсы (`GET /resources/approval-requests`, #1495).
- `events/calendar-events.ts` — каталог `CALENDAR_EVENTS` (`calendar.event_changed` в WS, `calendar.access_revoked` для очистки уведомлений исключённых/потерявших доступ участников, + 6 уведомлений `calendar.invited / event_updated / event_cancelled / rsvp_changed / reminder_triggered / resource_detached`).
- `calendar/resource-type.schemas.ts` — схемы типов ресурсов, правил (`allowOpenEnded`, `allowQuantityPool`, `requiresApproval`, `linkedResourceTypeId`, `linkedResourceOptional`), формы на Атрибутах (`form`) и лимитов (`RESOURCE_TYPE_LIMITS`).
- `calendar/resource-access.ts` — матрица доступа типа (`book`, `manageResources`) и единый резолвер прав `resolveResourceTypeViewerAccess` (для API, Web и MSW).
- `calendar/resource.schemas.ts` — паспорта ресурсов, статусы (`available | maintenance | archived`), количественный пул (`1..50`) и подсчёт доступных единиц (`availableNow`).
- `calendar/resource-booking.schemas.ts` — бронирования, режим выбора («конкретный» / «Любой свободный» `any_in_type`), проверка доступности, конфликты, предложенные свободные окна, парные брони, возврат ресурса и области правки/отмены серии (`this | following | all`).
- `calendar/recurrence.ts` — правила повторения (`daily | weekdays | weekly | monthly | yearly`) и детерминированный разворот серии (горизонт до 180 дней, не более 100 вхождений, часовой пояс `Europe/Minsk`).
- `events/resource-events.ts` — каталог событий `RESOURCE_EVENTS` (`resource.type_changed`, `resource.changed`, `resource.booking_*`), `RESOURCE_BROADCAST_EVENTS` и строгие zod-схемы payload.

## Модель данных и целостность (`apps/api/prisma/models/calendar.prisma`)

- Таблицы: `resource_types`, `resources`, `resource_booking_series`, `resource_bookings` (с `event_id` и `event_occurrence_start`), `calendar_events`, `calendar_event_attendees`, `calendar_event_exceptions`, `calendar_reminders`.
- **Повторения и напоминания (#471):** модель Master + Exceptions (`this | following | all`, `FOR UPDATE` для `override_rsvp_json`), 6-шаговый порядок блокировок `cfRegistry → resource_types_graph_advisory → resource_types (FOR UPDATE / FOR SHARE) → resources → calendar_events → resource_bookings` против deadlock, надёжные напоминания в `calendar_reminders` + минутный BullMQ sweeper (`FOR UPDATE SKIP LOCKED`, `UNIQUE(idempotency_key)`, авто-отмена просроченных строк без отправки, перерегистрация scheduler-ов на `ready`), включая `resource.booking_return_due` за 24 ч для броней ≥ 2 дней.
- **Пропущенные ресурсы серии:** исключения с `skippedResourceIds` при пересборке без смены времени/правила (например, правка только названия) не резервируются повторно и не дают `409 RESOURCE_BOOKING_CONFLICT` — включая `scope: 'this'` с полным payload и совпадающим составом ресурсов и `scope: 'following'` с переносом пропуска точки разбиения в хвост; при новом пропуске на том же вхождении старые и новые пропущенные ресурсы объединяются.
- **Целостность архива, связанных типов и активности сотрудников (#1873):** `CHECK ((status = 'archived') = (archived_at IS NOT NULL))` на `resources`; редактирование архивных ресурсов/типов запрещено (`409 CONFLICT`); архивация типа запрещена при активных входящих ссылках `linked_resource_type_id` (`409 RESOURCE_TYPE_IN_USE`); назначение ответственного ресурса (`ownerUserId`) и оформление брони за другого сотрудника (`holderUserId`) проверяют активность через `USER_PROFILE_READER.filterActiveUserIds`.
- **Виджет Главной (`dashboard/calendar-dashboard.provider.ts`):** источник `calendar` для `calendar_today` (до 5 ближайших встреч и срочных броней на сегодня + счётчики).
- **Счётчики и очереди действий (`counters/calendar-counters.service.ts`, #1495):** `GET /calendar/counters` (4-уровневые `UnreadBuckets` для рейки/вкладок/шапок по порогам `COUNTER_THRESHOLDS`: 1 рабочий день `workdayDeadlineCutoff` и 24 ч застоя заявок `staleThresholdCutoff` + флаг `canReviewRequests`), `GET /calendar/invitations` (1 ближайшая строка на повторяющуюся серию, без прошедших и «Событий компании») и `GET /resources/approval-requests` (фильтрация по `CalendarAccessService.canDecide`, без лишних запросов к `resource_bookings` у сотрудников без прав согласования).
- **Защита от двойного бронирования:** расширение `btree_gist` и ограничение `resource_bookings_no_overlap_excl` (`EXCLUDE USING gist` по `(resource_id, slot_index, tstzrange(starts_at, COALESCE(ends_at, 'infinity'), '[)')) WHERE status IN ('pending', 'confirmed')`).
- **Порядок блокировок:** транзакция бронирования блокирует задействованные ресурсы в детерминированном порядке `ORDER BY id ASC FOR UPDATE` (исключает deadlock при парной брони «Автомобиль + Водитель»).
- **Стартовый каталог:** 4 системных типа (`meeting_rooms`, `vehicles`, `drivers`, `equipment`) и 4 атрибута для формы автомобилей создаются миграцией `20261228100000_calendar_resources_core` с защитой ручных правок (`customized_at`, ADR-0021); демо-ресурсы сеются через `prisma/seed-calendar.ts`.

## Порты и межмодульная связность (I3, ADR-0012)

- **`CalendarPortsModule` (`calendar-ports.module.ts`):** экспортирует `RESOURCE_TYPE_READER` для `CustomFieldsModule` и `CALENDAR_PRIVACY_READER` для `WebPushPrivacyService` (`NotificationsModule`, fail-closed маскировка личных встреч на экране блокировки).
- **Потребляемые порты:** `ABSENCES_READER` (только `confirmed` с маскировкой), `TASK_DEADLINE_READER`, `USER_PROFILE_READER` (дни рождения без года рождения), `MEETING_CHAT_PORT` (`ChatMeetingPortsModule`, общий групповой чат серии; обработчик `events/meeting-conversation-deleted.handler.ts` сбрасывает `conversation_id` при `chat.conversation_deleted`, #1688), `SAVED_VIEW_READER` и `FILTER_ACTOR_RESOLVER` (`ViewsPortsModule` — пост-масочная фильтрация Контура Б `filterTree`/`viewId` по `evalFilterTree` с гарантией zero-oracle I-F4 для `GET /calendar/events` и `GET /resources/bookings`, #1319).
- **WebSocket-шлюз (`apps/gateway/src/route-envelope.ts` / `route-resource-event.ts`):** `calendar.event_changed` (`isCompanyEvent || wasCompanyEvent` → `PRESENCE_ROOM`, остальные → `audience`), `RESOURCE_BROADCAST_EVENTS` (без персонального `resource.booking_return_due`).

## Права и лимиты

- Глобальные права каталога (`Permission`): `workflow.manage` (настройка типов ресурсов в Автоматизации), `calendar.manage_all` (полное управление ресурсами, согласованиями и не-личными встречами) и `calendar.company_events` (публикация и редактирование общих «Событий компании»).
- Права по типам: `book` (создание/редактирование/отмена своих броней) и `manageResources` (ведение паспортов ресурсов без доступа к «Автоматизации»).
- Лимиты: типов ≤ 100, ресурсов ≤ 500, единиц в пуле `1..50`, окно запроса броней ≤ 400 дней, горизонт повторения ≤ 180 дней и ≤ 100 записей.
