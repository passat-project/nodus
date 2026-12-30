/**
 * Русские UI-строки модального окна «Заявки на ресурсы» (#1495, I15).
 * Вынесены из `ru-calendar.ts` по правилу I5 (≤ 300 строк).
 */
export const resourceRequestStrings = {
  button: 'Заявки',
  title: 'Заявки на ресурсы',
  empty: 'Новых заявок на согласование нет',
  emptyHint: 'Когда сотрудники запросят ваши ресурсы, заявки появятся здесь',
  urgent: 'Срочно',
  loadError: 'Не удалось загрузить заявки',
  openCard: 'Открыть бронь',
  approve: 'Одобрить',
  reject: 'Отклонить',
  rejectSubmit: 'Отклонить заявку',
} as const;

/** Уведомления о ресурсах и бронированиях (вынесены из `ru-calendar.ts` по I5). */
export const calendarNotificationStrings = {
  assignedOwner: 'Новое бронирование вашего ресурса',
  approvalRequested: 'Запрос на согласование бронирования',
  decision: 'Решение по бронированию ресурса',
  cancelledByOther: 'Бронирование ресурса отменено',
} as const;
