import type { NotificationFilter } from '@nodus/contracts';

/**
 * Канонические ключи журнала уведомлений в shared-слое (#100): второй
 * потребитель после features/notifications — сокет-инвалидатор (shared не
 * импортирует features; factory в фиче реэкспортирует эти ключи).
 */
export const notificationsKeys = {
  all: ['notifications'] as const,
  list: (filter: NotificationFilter, q?: string) =>
    q === undefined
      ? [...notificationsKeys.all, 'list', filter]
      : [...notificationsKeys.all, 'list', filter, q],
  /** Бесконечная пагинация журнала по курсору (Центр уведомлений, #1199). */
  infinite: (filter: NotificationFilter, q?: string) =>
    q === undefined
      ? [...notificationsKeys.all, 'infinite', filter]
      : [...notificationsKeys.all, 'infinite', filter, q],
  summary: () => [...notificationsKeys.all, 'summary'],
  /** Вынесено из-под `notificationsKeys.all`, чтобы WS-события ленты и прочтение уведомлений не рефетчили личные настройки (#2021). */
  settings: () => ['notification-settings'] as const,
};
