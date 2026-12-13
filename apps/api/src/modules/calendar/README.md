# Модуль `calendar`

Единый модуль календаря портала (#470, эпик #475, ADR-0067): на текущей фазе реализует подсистему ресурсов компании (переговорные, автомобили, водители, техника и инвентарь), а также закладывает основу для встреч и корпоративных событий (#471). Не-ядровой модуль за фичефлагом `calendar` (I10).

## Контракты (`@nodus/contracts`)

- `calendar/resource-type.schemas.ts` — схемы типов ресурсов, правил (`allowOpenEnded`, `allowQuantityPool`, `bookableInMeeting`, `requiresApproval`, `linkedResourceTypeId`, `linkedResourceOptional`), формы на Атрибутах (`form`) и лимитов (`RESOURCE_TYPE_LIMITS`).
- `calendar/resource-access.ts` — матрица доступа типа (`book`, `manageResources`) и единый резолвер прав `resolveResourceTypeViewerAccess` (для API, Web и MSW).
- `calendar/resource.schemas.ts` — паспорта ресурсов, статусы (`available | maintenance | archived`), количественный пул (`1..50`) и подсчёт доступных единиц (`availableNow`).
- `calendar/resource-booking.schemas.ts` — бронирования, режим выбора («конкретный» / «Любой свободный» `any_in_type`), проверка доступности, конфликты, предложенные свободные окна, парные брони, возврат ресурса и области правки/отмены серии (`this | following | all`).
- `calendar/recurrence.ts` — правила повторения (`daily | weekdays | weekly | monthly | yearly`) и детерминированный разворот серии (горизонт до 180 дней, не более 100 вхождений, часовой пояс `Europe/Minsk`).
- `events/resource-events.ts` — каталог событий `RESOURCE_EVENTS` (`resource.type_changed`, `resource.changed`, `resource.booking_*`), `RESOURCE_BROADCAST_EVENTS` и строгие zod-схемы payload.

## Модель данных и целостность (`apps/api/prisma/models/calendar.prisma`)

- Таблицы: `resource_types`, `resources`, `resource_booking_series`, `resource_bookings`.
- **Защита от двойного бронирования:** расширение `btree_gist` и ограничение `resource_bookings_no_overlap_excl` (`EXCLUDE USING gist` по `(resource_id, slot_index, tstzrange(starts_at, COALESCE(ends_at, 'infinity'), '[)')) WHERE status IN ('pending', 'confirmed')`).
- **Порядок блокировок:** транзакция бронирования блокирует задействованные ресурсы в детерминированном порядке `ORDER BY id ASC FOR UPDATE` (исключает deadlock при парной брони «Автомобиль + Водитель»).
- **Стартовый каталог:** 4 системных типа (`meeting_rooms`, `vehicles`, `drivers`, `equipment`) и 4 атрибута для формы автомобилей создаются миграцией `20261228100000_calendar_resources_core` с защитой ручных правок (`customized_at`, ADR-0021); демо-ресурсы сеются через `prisma/seed-calendar.ts`.

## Порты и межмодульная связность (I3, ADR-0012)

- **`CalendarPortsModule` (`calendar-ports.module.ts`):** экспортирует read-порт `RESOURCE_TYPE_READER` (`ports/resource-type-reader.{port,provider}.ts`) для `CustomFieldsModule` — проверка привязок `target_kind = 'resource_type'`, подсчёт использования атрибута в бронях и синхронная очистка слотов в `form_json` при удалении атрибута (работает даже при выключенном флаге `calendar`).
- **Уведомления (`NotificationsModule`):** читает только доменные outbox-события `RESOURCE_EVENTS` без импорта `CalendarPortsModule`.
- **WebSocket-шлюз (`apps/gateway/src/route-envelope.ts`):** пропускает только обезличенные идентификаторы (`{ typeId, change }`, `{ resourceId, typeId, change }`, `{ bookingId, resourceId, typeId }`) без `title` и `hideDetails`.

## Права и лимиты

- Глобальные права каталога (`Permission`): `calendar.manage_all` (полное управление типами, ресурсами и согласованиями) и `calendar.company_events` (задел для #471).
- Права по типам: `book` (создание/редактирование/отмена своих броней) и `manageResources` (ведение паспортов ресурсов без доступа к «Автоматизации»).
- Лимиты: типов ≤ 100, ресурсов ≤ 500, единиц в пуле `1..50`, окно запроса броней ≤ 400 дней, горизонт повторения ≤ 180 дней и ≤ 100 записей.
