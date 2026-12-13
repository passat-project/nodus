import type { NotificationKind } from '../notifications/notifications.schemas.js';

/** UI-строки модуля уведомлений (#100): секция вынесена из ru.ts (I5). */
export const notificationsStrings = {
  /** Деградация домена (I10/G4): журнал недоступен. */
  feedUnavailable: 'Журнал уведомлений недоступен',
  /** Секция важного: иерархия блоков = иерархия приоритетов (срочно → высокий → средний). */
  attentionSection: 'ТРЕБУЮТ ВНИМАНИЯ',
  lowSection: 'НИЗКИЙ ПРИОРИТЕТ',
  allClean: 'Всё разобрано',
  /** Табы-фильтры ленты (Slack-паттерн: один всегда активен) + окно «+» (#189).
   *  Терминология #177: пользователь видит ОДНО слово «Важное» везде
   *  (молния, чип пузыря, вкладка, метка приоритета); кодовые имена urgent. */
  pillAll: 'Все',
  pillUrgent: 'Важные',
  pillMentions: 'Упоминания',
  tabAdd: 'Настроить вкладки',
  tabsDialogTitle: 'Вкладки уведомлений',
  tabsDialogCreate: 'Новая вкладка',
  tabsDialogEdit: 'Вкладка',
  tabsNameLabel: 'Название',
  tabsNamePlaceholder: 'Например: Посты каналов',
  tabsPrioritiesLabel: 'Приоритеты',
  tabsKindsLabel: 'Типы событий',
  tabsSystemLabel: 'Системные вкладки',
  tabsSystemHint: 'Вкладка «Все» всегда доступна',
  tabsCreateButton: 'Создать',
  tabsSaveButton: 'Сохранить',
  tabsCancelButton: 'Отмена',
  tabsRename: 'Переименовать',
  tabsDelete: 'Удалить',
  tabsHide: 'Скрыть',
  tabNoResults: 'Ничего не найдено',
  tabAnyFilter: 'без фильтра — все события',
  /** Метки приоритетов в строке (E11: контраст в обеих темах). */
  priorityUrgent: 'Важное',
  priorityHigh: 'Высокий',
  priorityMedium: 'Средний',
  priorityLow: 'Низкий',
  /** Заголовок строки по kind (без гендера: существительные). */
  kindTitles: {
    'urgent.message': 'Важное сообщение',
    'chat.direct_message': 'Личное сообщение',
    'chat.group_message': 'Сообщение в беседе',
    'chat.mention': 'Упоминание',
    'chat.thread_reply': 'Ответ в обсуждении',
    'chat.channel_post': 'Запись в канале',
    'chat.message_edited': 'Сообщение отредактировано',
    'action.assignment': 'Поручение',
    'action.approval': 'Согласование',
    'action.deadline': 'Срок',
    'action.decision': 'Ждёт вашего решения',
    'action.press': 'Нужно сдать результат',
    'task.press_returned': 'Результат возвращён',
    'task.press_blocked': 'Все сдали — проверьте условия',
    'task.completed': 'Задача выполнена',
    'task.returned': 'Возврат в работу',
    'task.awaiting_approval': 'Ждёт утверждения',
    'task.cancelled': 'Задача отменена',
    'task.rejected': 'Задача отклонена',
    'task.approved': 'Задача принята',
    'task.deadline_changed': 'Срок изменён',
    'task.observer_added': 'Вас добавили наблюдателем',
    'letter.observer_added': 'Вас добавили наблюдателем',
    'letter.arrived': 'Поступило письмо',
    'mail.sync_failed': 'Почта не принимается',
    'letter.send_failed': 'Исходящее не отправлено',
    step_notice: 'Уведомление по записи',
    rule_disabled: 'Правило отключено',
    'task.stage_action': 'Ждёт вашего действия',
    'project.action_required': 'Проект ждёт вашего действия',
    'project.stage_changed': 'Стадия проекта изменена',
    'file.storage_notice': 'Большой объём файлов в хранилище',
    'resource.booking_assigned_owner': 'Бронирование вашего ресурса',
    'resource.booking_approval_requested': 'Запрос на согласование брони',
    'resource.booking_decision': 'Решение по бронированию',
    'resource.booking_cancelled_by_other': 'Бронирование отменено',
    'resource.booking_return_due': 'Завтра нужно вернуть ресурс',
    'calendar.invited': 'Приглашение на встречу',
    'calendar.event_updated': 'Встреча изменена',
    'calendar.event_cancelled': 'Встреча отменена',
    'calendar.rsvp_changed': 'Ответ на приглашение',
    'calendar.reminder': 'Напоминание о встрече',
    'calendar.resource_detached': 'Бронирование для встречи снято',
  } satisfies Record<NotificationKind, string>,
  /** Заголовок окна Центра уведомлений (#1199). */
  centerTitle: 'Уведомления',
  /** Переключатель режимов журнала в Центре уведомлений (#1199). */
  modeUnread: 'Новые',
  modeHistory: 'История',
  /** Поиск по журналу уведомлений (серверный ?q=, #1199). */
  searchPlaceholder: 'Поиск по уведомлениям',
  searchClear: 'Очистить поиск',
  /** Кнопка догрузки следующей страницы по курсору (#1199). */
  loadMore: 'Показать ещё',
  loadingMore: 'Загрузка…',
  /** Кнопка возврата из встроенного ридера к списку (#1199). */
  backToList: 'К списку',
  /** Настройки режима «Не беспокоить» в шапке Центра (#1199). */
  dndTitle: 'Не беспокоить',
  dndHint: 'Скрывать всплывающие уведомления (важные приходят всегда)',
  dndFrom: 'С',
  dndTo: 'До',
  /** Пустое состояние вкладки «История» (#1199). */
  centerEmptyHistory: 'История уведомлений пуста',
  /** Кнопка колокольчика в топбаре и шапке карточек (#1199). */
  bellLabel: 'Уведомления',
  /** Союз счётчиков «N из M» (заряды молнии, счётчик попапа удалён). */
  ackStatusOf: 'из',
  /** Молния композера (#177, ревизия модели 05.10): клик = вкл/выкл
   *  «Важного» (канон Яндекса); состояние — цвет глифа; тултип объясняет
   *  остаток лимита (части собираются клиентом: urgentToday + ackStatusOf). */
  urgentToggle: 'Важное',
  urgentToggleHint: 'Верхний ярус уведомлений, пробивает «Не беспокоить»',
  urgentToday: 'Осталось важных сегодня:',
  urgentLimitReached: 'Лимит важных на сегодня исчерпан',
  /** Тосты: стак личного (каждое отдельно) / сводная карточка действий. */
  toastActionsSummary: 'Требуют внимания',
  toastUrgentRepeat: 'Напоминание',
  toastOpen: 'Открыть',
  /** Встроенная панель деталей уведомления (#1199). */
  detailTitle: 'Уведомление',
  detailOpenSource: 'Перейти к источнику',
};

export type NotificationsStrings = typeof notificationsStrings;
