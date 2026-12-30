import { CALENDAR_WITHOUT_PERMISSION } from './rbac-inventory.calendar.js';
import { KB_WITHOUT_PERMISSION } from './rbac-inventory.kb-reasons.js';
import { PROJECTS_WITHOUT_PERMISSION } from './rbac-inventory.projects.js';
import { REGISTRIES_WITHOUT_PERMISSION } from './rbac-inventory.registries.js';
import { REPORTS_WITHOUT_PERMISSION } from './rbac-inventory.reports-reasons.js';
import { WORKFLOWS_WITHOUT_PERMISSION } from './rbac-inventory.workflows.js';

/**
 * Данные RBAC-инвентаризации (I8, #320, #334): причины осознанных исключений
 * — маршруты без права и публичные. Тест-сканер — rbac-inventory.test.ts;
 * реестр только растёт: убранный маршрут валит тест «списки не протухают».
 */
import { CHAT_MEMBERSHIP, CHAT_POLL_ROUTE_REASONS } from './rbac-inventory.poll-routes.js';

const SELF = 'субъект — сам пользователь (свой аккаунт, профиль, настройки, уведомления)';
const OWN_FAVORITES = 'своё «Избранное» — только записи текущего пользователя';
const STICKER_OWNER = 'владелец личного пака; корпоративный — право sticker.manage в сервисе';
const TASK_ACCESS = 'участие в задаче — политика доступа задач в сервисе (по задаче)';
const CATALOG = 'общий справочник/каталог для всех сотрудников, без персональных данных (I15)';
const COUNTERPARTIES =
  'общий справочник контрагентов (контакты внешних лиц — ADR-0033); мутации — crm.create/crm.manage';
const CUSTOM_FIELDS =
  'реестр определений атрибутов — общий каталог без персональных данных: нужен карточкам, ' +
  'фильтрам и окнам переходов каждому сотруднику; мутации — custom_field.manage (#431)';
const VISIBLE_STICKERS = 'видимые паки: корпоративные + свои/установленные (фильтр в сервисе)';
const TASK_VISIBILITY =
  'фильтр видимости задач в сервисе (участие, подчинённые по оргструктуре, task.view_all)';
const TASK_VISIBLE_ONE =
  'видимость задачи (visibleRow: участие, оргструктура, task.view_all), чужая — 404';
const TASK_STAGES = 'каталог стадий + счётчики по фильтру видимости задач';
const LETTER_VISIBILITY =
  'видимость писем в сервисе (Р7): зарегистрированное — всем, незарегистрированное — ' +
  'только correspondence.register; box=new без права — 403';
const LETTER_VISIBLE_ONE =
  'видимость письма (visibleRow, Р7) + условия кнопки в движке; невидимое — 404';
const LETTER_RESOLVERS =
  'адресаты «Принимают решения» — ФИО и аватар активных сотрудников (справочник), ' +
  'нужен форме регистрации письма';
const LETTER_CHAT =
  'членство в беседе письма — адресат или участник (порт LETTER_CHAT_READER), иначе 404';
const STICKER_BY_ID =
  'любой неудалённый пак по id — раздача «из чата»; личные паки не секретны (осознанно, findPack)';
const DIRECT_CHAT =
  'find-or-create личной беседы с сотрудником (канон мессенджера): новая — только с действующим, существующая — и с уволенным (история), #343';
const FILE_ACCESS =
  'доступ к файлу — resolveAccess по контекстам FileAccessRegistry (владелец, участник беседы, ' +
  'видимое письмо/задача); чужим — 404';
const HOME =
  'витрина Главной: число сотрудников и ближайшие дни рождения (день и месяц, без года — решение владельца #342) — любому вошедшему';
const FILE_SERVERS =
  'разрешённые файловые серверы (#558): список нужен каждому сотруднику, чтобы показать «Открыть» у пути; меняет portal.settings.manage';
const SEARCH_VISIBILITY =
  'единый поиск (#952): pre-filter видимости в сервисе — наборы портов задач (участие/подчинённые/' +
  'проекты/решающий), проектов, бесед (членство без hidden ∪ гейтованный решающий), формула письма ' +
  '(регистратор/адресат/конфиденциальность/«Новые»), directory.read для сотрудников; выключенный ' +
  'модуль не отдаёт свой тип';
const SAVED_VIEWS_READ =
  'сохранённые настройки списков (#435): чтение — видимость рамки (проект — участию, журнал — свой набор, чужие личные не отдаются)';
const SAVED_VIEWS_WRITE =
  'сохранённые настройки списков (#435): права уровней в сервисе — личную правит владелец, проектную руководство проекта, списка типа workflow.manage; чужую — 404';
const LIST_EXPORT =
  'выгрузка CSV списка (#435): та же видимость строк, что у списка (рамка+фильтр+видимость), файл — подписанной ссылкой';

export const INTENTIONALLY_WITHOUT_PERMISSION: Record<string, string> = {
  // Чтение (#334)
  'GET /settings/file-servers': FILE_SERVERS,
  // Поиск по порталу (#952, #1395): невидимое отсекается pre-filter в сервисе.
  'GET /search': SEARCH_VISIBILITY,
  'GET /search/mention-suggestions': SEARCH_VISIBILITY,
  // Просмотр файла по ID из единого поиска (#1833): доступ проверяется через resolveAccess.
  'GET /files/:id/view': FILE_ACCESS,
  // Списки и фильтры (#435, #1319): права уровней (вкл. SystemRole.ADMIN для company/apply) — в сервисе views.
  'GET /views': SAVED_VIEWS_READ,
  'GET /views/workspace': SAVED_VIEWS_READ,
  'PUT /views/prefs/:viewKey': SELF,
  'POST /views/company-defaults/apply':
    'команда Администратора «Применить для всех» (#1319): строго SystemRole.ADMIN через ROLE_MEMBERSHIP_READER в FilterDefaultsService (отклонение O1)',
  'GET /views/:id': SAVED_VIEWS_READ,
  'POST /views': SAVED_VIEWS_WRITE,
  'PATCH /views/:id': SAVED_VIEWS_WRITE,
  'DELETE /views/:id': SAVED_VIEWS_WRITE,
  'POST /views/export': LIST_EXPORT,
  'GET /views/export/:id': LIST_EXPORT,
  'GET /auth/me': SELF,
  'GET /auth/sessions': SELF,
  'POST /auth/admin-mode/enable':
    'временный «Режим администратора» (#2018): субъект — сам пользователь, проверка роли admin в БД, пароля и ADMIN_ALLOWED_CIDRS внутри AdminModeService',
  'POST /auth/admin-mode/disable': SELF,
  'POST /observability/rum':
    'self-hosted телеметрия Web Vitals любого вошедшего сотрудника в pino-лог (без БД, лимит 30 батчей/мин, #1432)',
  // Личные настройки (#745): субъект — сам сотрудник, userId только из
  // access-токена; чужой профиль недоступен (IDOR).
  'GET /me/preferences': SELF,
  'PUT /me/preferences': SELF,
  'GET /notifications': SELF,
  'GET /notifications/summary': SELF,
  'GET /notifications/settings': SELF,
  'GET /notifications/custom-sound': SELF,
  'GET /notifications/:id/deliveries': SELF,
  'GET /notifications/push/vapid-key': SELF,
  'GET /notifications/push/subscriptions': SELF,
  'GET /tasks/timer': SELF,
  'GET /tasks/time-entries/summary':
    'сводка трудозатрат сотрудника за период (#1855): свои, подчинённые по оргструктуре или task.view_all + фильтр видимости задач (visibleTasksWhere) в сервисе',
  'GET /workflows/:id':
    'схема маршрута без персональных данных — решение владельца: типы и схемы видят все (#378, #428)',
  'GET /chat/conversations': CHAT_MEMBERSHIP,
  'GET /chat/conversations/unread-summary':
    'сводка непрочитанных ТОЛЬКО своих бесед — та же граница членства, что у списка',
  'POST /chat/conversations/direct/:userId': DIRECT_CHAT,
  'DELETE /chat/conversations/:id': CHAT_MEMBERSHIP,
  'GET /chat/conversations/:id/members': CHAT_MEMBERSHIP,
  'GET /chat/conversations/:id/messages': CHAT_MEMBERSHIP,
  'GET /chat/conversations/:id/messages/lookup': CHAT_MEMBERSHIP,
  'GET /chat/conversations/:id/pins': CHAT_MEMBERSHIP,
  'GET /chat/conversations/:id/threads': CHAT_MEMBERSHIP,
  'GET /chat/conversations/:id/threads/state': CHAT_MEMBERSHIP,
  'GET /chat/conversations/:id/unread-anchors': CHAT_MEMBERSHIP,
  'POST /chat/conversations/:id/reactions/read': CHAT_MEMBERSHIP,
  'POST /chat/conversations/:id/mentions/read': CHAT_MEMBERSHIP,
  'GET /chat/conversations/:id/attachments': CHAT_MEMBERSHIP,
  'GET /chat/conversations/:id/attachments/counts': CHAT_MEMBERSHIP,
  'GET /chat/conversations/:id/attachments/gallery': CHAT_MEMBERSHIP,
  // Обратные ссылки (#1395): двойной замок в сервисе — видимость цели (404 без оракула) +
  // SQL pre-filter по readableConversationIds зрителя (личные/закрытые чаты скрыты).
  'GET /chat/backlinks/count': CHAT_MEMBERSHIP,
  'GET /chat/backlinks': CHAT_MEMBERSHIP,
  'GET /chat/conversations/by-task/:taskId': TASK_ACCESS,
  // Канал проекта (#52, Р8): доступ проверяет сервис (участие в проекте),
  // не RBAC-право.
  'GET /chat/conversations/by-project/:projectId': TASK_ACCESS,
  'GET /chat/conversations/by-letter/:letterId': LETTER_CHAT,
  'GET /letters': LETTER_VISIBILITY,
  'GET /letters/counters': LETTER_VISIBILITY,
  'GET /letters/resolvers': LETTER_RESOLVERS,
  'GET /letters/stages':
    'каталог живых стадий писем из PROCESS_CATALOG_READER (фильтрация по видимым типам для viewerId, #1319)',
  'GET /letters/:id': LETTER_VISIBLE_ONE,
  // Формулы ячеек атрибутов письма (#632): чтение — видимость письма,
  // мутации — canEdit письма в сервисе.
  'GET /letters/:id/custom-fields/:fieldId/formula': LETTER_VISIBLE_ONE,
  'PUT /letters/:id/custom-fields/:fieldId/formula': LETTER_VISIBLE_ONE,
  'DELETE /letters/:id/custom-fields/:fieldId/formula': LETTER_VISIBLE_ONE,
  'POST /letters/:id/view': LETTER_VISIBLE_ONE,
  'POST /letters/:id/join': LETTER_VISIBLE_ONE,
  'GET /letters/:id/transitions': LETTER_VISIBLE_ONE,
  // Поручения и сбор отметок письма (#463): видимость письма (404 без
  // оракула) + права кнопки/хоста сбора проверяет сервис.
  'GET /letters/:id/assignments': LETTER_VISIBLE_ONE,
  'POST /letters/:id/press/submit': LETTER_VISIBLE_ONE,
  'POST /letters/:id/press/withdraw': LETTER_VISIBLE_ONE,
  'POST /letters/:id/press/return': LETTER_VISIBLE_ONE,
  'POST /letters/:id/press/exclude': LETTER_VISIBLE_ONE,
  'POST /letters/:id/transitions/:transitionId': LETTER_VISIBLE_ONE,
  // Действия письма без смены статуса (#633, аудит В1): та же граница, что у
  // кнопок перехода — видимость письма проверяет сервис (404 чужому).
  'GET /letters/:id/actions': LETTER_VISIBLE_ONE,
  'POST /letters/:id/actions/:actionId/press': LETTER_VISIBLE_ONE,
  'GET /letters/:id/history': LETTER_VISIBLE_ONE,
  // Дерево «ёлочки» (#461, Р2): видимость письма в сервисе, невидимый корень —
  // 404 без оракула; дочерние узлы фильтруются той же функцией.
  'GET /letters/:id/tree': LETTER_VISIBLE_ONE,
  // Исходящие письма (#464): создать черновик может любой сотрудник (доступ типа
  // проверяет каталог «Процессов»); правка, файлы, связи и приглашение в черновике
  // доступны автору/участникам обсуждения и канцелярии — матрица прав в сервисах.
  'POST /letters/outgoing':
    'создание исходящего письма доступно любому сотруднику с доступом к типу в каталоге «Процессов» (#464)',
  'PATCH /letters/:id':
    'правка реквизитов письма в сервисе: канцелярия всегда, автор/участники обсуждения — в черновике исходящего (#464)',
  'POST /letters/:id/attachments':
    'загрузка файлов письма в сервисе: автор/участники в черновике исходящего (main/attachment) или канцелярия после регистрации (signed_scan) (#464)',
  'DELETE /letters/:id/attachments/:attachmentId':
    'удаление файла письма в сервисе: автор/участники в черновике исходящего или канцелярия для signed_scan (#464)',
  'POST /letters/:id/participants':
    'приглашение в обсуждение в сервисе: канцелярия всегда, автор — в черновике исходящего (#464)',
  'POST /letters/:id/relations':
    'связи писем в сервисе: канцелярия всегда, автор — в черновике исходящего (#464)',
  'DELETE /letters/:id/relations/:relationId':
    'снятие связи письма в сервисе: канцелярия всегда, автор — в черновике исходящего (#464)',
  'GET /chat/favorites': OWN_FAVORITES,
  'GET /chat/favorites/labels': OWN_FAVORITES,
  'GET /chat/favorites/sources': OWN_FAVORITES,
  'GET /chat/stickers/packs': VISIBLE_STICKERS,
  'GET /chat/stickers/packs/:id': STICKER_BY_ID,
  'GET /chat/urgent/policy': SELF,
  'GET /dictionaries': CATALOG,
  'PATCH /absences/settings':
    'настройки согласования и напоминаний меняют absence.manage или absence.approve (проверка в сервисе, #1485)',
  'GET /counterparties': COUNTERPARTIES,
  'GET /counterparties/similar': COUNTERPARTIES,
  'GET /counterparties/:id': COUNTERPARTIES,
  'GET /dictionaries/:code/items': CATALOG,
  'GET /custom-fields/definitions': CUSTOM_FIELDS,
  // Номера записи (#630): видимость записи проверяет реестр носителей —
  // отдельного права нет, иначе наблюдатель без custom_field.manage не
  // увидит номер своей задачи.
  'GET /custom-fields/numbering/host/:kind/:id':
    'номера записи видны тем, кто видит саму запись (проверка в сервисе)',
  'GET /files/:id/office-session': FILE_ACCESS,
  'GET /files/:id/versions': FILE_ACCESS,
  'GET /home/summary': HOME,
  'GET /home/dashboard':
    'корпоративная Главная видна всем авторизованным сотрудникам; редактирование закрыто правом home.manage (#1201)',
  'GET /home/sources':
    'каталог доступных BI-источников и открытых каналов мессенджера без приватных данных; фильтрация открытых каналов в сервисе (#1201)',
  'POST /home/widgets/query':
    'вычисление BI-виджета Главной от имени текущего сотрудника: каждый модульный провайдер применяет свою границу видимости и прав I8 (#1201)',
  'GET /tasks': TASK_VISIBILITY,
  'GET /tasks/stages': TASK_STAGES,
  'GET /workflows/types': CATALOG,
  'GET /tasks/:id': TASK_VISIBLE_ONE,
  'GET /tasks/:id/branch': `${TASK_VISIBLE_ONE}; маскировка невидимых узлов ветки — #343`,
  'GET /tasks/:id/relations': TASK_VISIBLE_ONE,
  'GET /tasks/:id/results': TASK_VISIBLE_ONE,
  'GET /tasks/:id/history': TASK_VISIBLE_ONE,
  'GET /tasks/:id/time-entries': TASK_VISIBLE_ONE,
  'GET /tasks/:id/time-entries/history': TASK_VISIBLE_ONE,
  'GET /tasks/:id/transitions': TASK_VISIBLE_ONE,
  // Действия без смены статуса (#633): список — зрителю задачи (видимость и
  // исполняемость фильтрует движок), нажатие — праву действий задачи.
  'GET /tasks/:id/actions': TASK_VISIBLE_ONE,
  // Формулы ячеек атрибутов (#632): чтение — зрителю задачи, мутации и
  // dry-run переноса — праву правки задачи (canEdit) в сервисе.
  'GET /tasks/:id/custom-fields/:fieldId/formula': TASK_VISIBLE_ONE,
  'POST /custom-fields/formulas/validate':
    'проверка AST без записи — нужна редактору формул каждому, кто может править атрибуты ' +
    'своих записей; данные реестра не персональные (как чтение реестра #431)',
  'POST /custom-fields/formulas/evaluate':
    'превью без записи: доступ к контексту проверяет резолвер источника (Р7) — ' +
    'невидимый хост/источник даёт 404 без оракула',
  'PUT /tasks/:id/custom-fields/:fieldId/formula': TASK_ACCESS,
  'DELETE /tasks/:id/custom-fields/:fieldId/formula': TASK_ACCESS,
  'POST /tasks/:id/move-preview': TASK_ACCESS,
  'POST /tasks/:id/view': TASK_VISIBLE_ONE,
  'GET /tasks/counters': TASK_VISIBILITY,
  // Изменения (#320)
  'POST /auth/logout-all': SELF,
  'DELETE /auth/sessions/:id': SELF,
  'POST /auth/change-password': SELF,
  'PATCH /directory/users/me': SELF,
  'POST /directory/users/me/avatar': SELF,
  'DELETE /directory/users/me/avatar': SELF,
  'PATCH /notifications/settings': SELF,
  'POST /notifications/read-by-source': SELF,
  'POST /notifications/:id/read': SELF,
  'POST /notifications/push/subscriptions': SELF,
  'DELETE /notifications/push/subscriptions': SELF,
  'DELETE /notifications/push/subscriptions/:id': SELF,
  'POST /chat/conversations': CHAT_MEMBERSHIP,
  'PATCH /chat/conversations/:id': CHAT_MEMBERSHIP,
  'PUT /chat/conversations/:id/draft': CHAT_MEMBERSHIP,
  'PATCH /chat/conversations/:id/info': CHAT_MEMBERSHIP,
  'POST /chat/conversations/:id/avatar': CHAT_MEMBERSHIP,
  'DELETE /chat/conversations/:id/avatar': CHAT_MEMBERSHIP,
  'POST /chat/conversations/:id/members': CHAT_MEMBERSHIP,
  'PATCH /chat/conversations/:id/members/:userId': CHAT_MEMBERSHIP,
  'DELETE /chat/conversations/:id/members/:userId': CHAT_MEMBERSHIP,
  'POST /chat/conversations/:id/leave': CHAT_MEMBERSHIP,
  'POST /chat/conversations/:id/read': CHAT_MEMBERSHIP,
  'POST /chat/conversations/:id/threads/:rootId/watch': CHAT_MEMBERSHIP,
  'POST /chat/conversations/:id/messages/:messageId/pin': CHAT_MEMBERSHIP,
  'DELETE /chat/conversations/:id/messages/:messageId/pin': CHAT_MEMBERSHIP,
  'POST /chat/conversations/:id/messages/:messageId/reactions': CHAT_MEMBERSHIP,
  'POST /chat/conversations/:id/messages/:messageId/listened': CHAT_MEMBERSHIP,
  'POST /chat/conversations/:id/messages/:messageId/attachments/:attachmentId/transcribe':
    CHAT_MEMBERSHIP,
  'POST /chat/conversations/:id/forward': CHAT_MEMBERSHIP,
  'POST /chat/conversations/:id/messages': CHAT_MEMBERSHIP,
  'PATCH /chat/conversations/:id/messages/:messageId': CHAT_MEMBERSHIP,
  'DELETE /chat/conversations/:id/messages/:messageId': CHAT_MEMBERSHIP,
  'POST /chat/conversations/:id/messages/batch-delete': CHAT_MEMBERSHIP,
  ...CHAT_POLL_ROUTE_REASONS,
  'POST /chat/attachments': CHAT_MEMBERSHIP,
  'DELETE /chat/attachments/:id': CHAT_MEMBERSHIP,
  'POST /chat/favorites': OWN_FAVORITES,
  'PATCH /chat/favorites/:messageId': OWN_FAVORITES,
  'DELETE /chat/favorites/:messageId': OWN_FAVORITES,
  'POST /chat/stickers/packs': STICKER_OWNER,
  'PATCH /chat/stickers/packs/:id': STICKER_OWNER,
  'DELETE /chat/stickers/packs/:id': STICKER_OWNER,
  'POST /chat/stickers/packs/:id/stickers': STICKER_OWNER,
  'DELETE /chat/stickers/stickers/:id': STICKER_OWNER,
  'POST /chat/stickers/packs/:id/install': SELF,
  'DELETE /chat/stickers/packs/:id/install': SELF,
  'POST /tasks/bulk': TASK_ACCESS,
  'PATCH /tasks/:id': TASK_ACCESS,
  'DELETE /tasks/:id': TASK_ACCESS,
  'POST /tasks/:id/attachments': TASK_ACCESS,
  'DELETE /tasks/:id/attachments/:attachmentId': TASK_ACCESS,
  'POST /tasks/:id/participants': TASK_ACCESS,
  'DELETE /tasks/:id/participants/:userId': TASK_ACCESS,
  'POST /tasks/:id/checklist': TASK_ACCESS,
  'PATCH /tasks/:id/checklist/:itemId': TASK_ACCESS,
  'DELETE /tasks/:id/checklist/:itemId': TASK_ACCESS,
  'POST /tasks/:id/relations': TASK_ACCESS,
  'DELETE /tasks/:id/relations/:relationId': TASK_ACCESS,
  'POST /tasks/:id/results': TASK_ACCESS,
  'PATCH /tasks/:id/results/:resultId': TASK_ACCESS,
  'DELETE /tasks/:id/results/:resultId': TASK_ACCESS,
  'POST /tasks/:id/transitions/:transitionId': TASK_ACCESS,
  'POST /tasks/:id/actions/:actionId/press': TASK_ACCESS,
  'POST /tasks/:id/press/submit': TASK_ACCESS,
  'POST /tasks/:id/press/withdraw': TASK_ACCESS,
  'POST /tasks/:id/press/return': TASK_ACCESS,
  'POST /tasks/:id/press/exclude': TASK_ACCESS,
  'POST /tasks/:id/type': TASK_ACCESS,
  'POST /tasks/:id/time-entries': TASK_ACCESS,
  'PATCH /tasks/time-entries/:entryId': TASK_ACCESS,
  'DELETE /tasks/time-entries/:entryId': TASK_ACCESS,
  'POST /tasks/:id/timer/start': TASK_ACCESS,
  'POST /tasks/timer/stop': SELF,
  'POST /tasks/timer/pause': SELF,
  'POST /tasks/timer/resume': SELF,
  // Проекты (#52, #38), база знаний (#1208), реестры (#636), действия папок (#865) и workflows (#856).
  ...PROJECTS_WITHOUT_PERMISSION,
  ...KB_WITHOUT_PERMISSION,
  ...REGISTRIES_WITHOUT_PERMISSION,
  ...REPORTS_WITHOUT_PERMISSION,
  ...WORKFLOWS_WITHOUT_PERMISSION,
  ...CALENDAR_WITHOUT_PERMISSION,
};

/** Публичные маршруты (`@Public`: без аутентификации вообще) — реэкспорт по I5. */
export { INTENTIONALLY_PUBLIC } from './rbac-inventory.public-reasons.js';
