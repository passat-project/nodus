/**
 * Причины отсутствия `@RequirePermissions` на маршрутах модуля `calendar` (#470, Р7):
 * - чтение каталога типов, ресурсов, доступности и броней доступно всем авторизованным
 *   (с маскировкой приватных броней `hideDetails` в `BookingPresenterService`);
 * - мутации типов защищены `@RequirePermissions(Permission.WORKFLOW_MANAGE)`;
 * - мутации ресурсов и броней проверяют per-type ACL (`book` / `manageResources`),
 *   владение (`holderUserId`/`createdById`/`ownerUserId`) и глобальное право
 *   `calendar.manage_all` внутри сервисов (I8).
 */
const CALENDAR_READ =
  'каталог типов, ресурсов и диаграмма Ганта видны всем авторизованным; приватные брони маскируются hideDetails в сервисе (#470)';
const CALENDAR_RESOURCE_MANAGE =
  'управление ресурсом проверяет per-type право manageResources или calendar.manage_all в сервисе (#470)';
const CALENDAR_BOOKING_CREATE =
  'создание брони проверяет per-type право book и запрет чужого holderUserId без manageResources/calendar.manage_all (#470)';
const CALENDAR_BOOKING_MUTATE =
  'правка/возврат/отмена/согласование брони проверяют владение, ownerUserId, manageResources и calendar.manage_all в сервисе (#470)';
const CALENDAR_MEETINGS_READ =
  'свои встречи и события компании видны участникам/всем; чужие события маскируются в opaqueBusy, приватные — 404/canAdminCancel в сервисе (#471)';
const CALENDAR_MEETINGS_WRITE =
  'любой сотрудник создаёт/редактирует свои встречи; события компании — calendar.company_events, чужие — calendar.manage_all в сервисе (#471)';
const CALENDAR_MEETINGS_LAYERS =
  'опциональные слои календаря: задачи фильтруются visibleTasksWhere(mine), дни рождения — проверка directory.read и без года рождения в сервисе (#471)';
const CALENDAR_COUNTERS_AND_QUEUES =
  'личные счётчики, неотвеченные приглашения пользователя и очередь заявок на ресурсы строго по canDecide/ownerUserId/manageResources в сервисе (#1495)';
const CALENDAR_WORK_CALENDAR_READ =
  'производственный календарь компании (праздники и переносы) виден всем авторизованным для подсветки выходных в календаре и дейтпикерах (#2061)';

export const CALENDAR_WITHOUT_PERMISSION: Record<string, string> = {
  'GET /calendar/work-calendar': CALENDAR_WORK_CALENDAR_READ,
  'GET /calendar/counters': CALENDAR_COUNTERS_AND_QUEUES,
  'GET /calendar/invitations': CALENDAR_COUNTERS_AND_QUEUES,
  'GET /calendar/events': CALENDAR_MEETINGS_READ,
  'POST /calendar/events': CALENDAR_MEETINGS_WRITE,
  'GET /calendar/events/:id': CALENDAR_MEETINGS_READ,
  'PATCH /calendar/events/:id': CALENDAR_MEETINGS_WRITE,
  'POST /calendar/events/:id/cancel': CALENDAR_MEETINGS_WRITE,
  'POST /calendar/events/:id/rsvp': CALENDAR_MEETINGS_READ,
  'POST /calendar/events/:id/chat': CALENDAR_MEETINGS_READ,
  'POST /calendar/availability': CALENDAR_MEETINGS_READ,
  'GET /calendar/layers/task-deadlines': CALENDAR_MEETINGS_LAYERS,
  'GET /calendar/layers/birthdays': CALENDAR_MEETINGS_LAYERS,
  'GET /resources/types': CALENDAR_READ,
  'GET /resources': CALENDAR_READ,
  'POST /resources': CALENDAR_RESOURCE_MANAGE,
  'PATCH /resources/:id': CALENDAR_RESOURCE_MANAGE,
  'POST /resources/:id/archive': CALENDAR_RESOURCE_MANAGE,
  'POST /resources/availability': CALENDAR_READ,
  'GET /resources/approval-requests': CALENDAR_COUNTERS_AND_QUEUES,
  'GET /resources/bookings': CALENDAR_READ,
  'POST /resources/bookings': CALENDAR_BOOKING_CREATE,
  'GET /resources/bookings/:id': CALENDAR_READ,
  'PATCH /resources/bookings/:id': CALENDAR_BOOKING_MUTATE,
  'POST /resources/bookings/:id/decide': CALENDAR_BOOKING_MUTATE,
  'POST /resources/bookings/:id/return': CALENDAR_BOOKING_MUTATE,
  'POST /resources/bookings/:id/cancel': CALENDAR_BOOKING_MUTATE,
};
