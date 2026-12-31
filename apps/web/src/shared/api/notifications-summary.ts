import { useQuery } from '@tanstack/react-query';
import type { NotificationSummary } from '@nodus/contracts';

import { api } from '../api-client.js';
import { notificationsKeys } from '../notifications-keys.js';
import { useModuleEnabled } from './module-available.js';

/**
 * Сводка уведомлений (`GET /notifications/summary`, #100, #2081):
 * - счётчики колокольчика (`urgent`/`high`/`medium`/`low` + вкладки Центра);
 * - 4-уровневая сводка `taskbar` для значка панели задач Windows, трея и вкладки.
 *
 * Живёт в `shared/api`, чтобы `useUnreadTitle` читал тот же кэш TanStack Query,
 * не нарушая границы модулей (I6) и не создавая лишних HTTP-запросов.
 */
export function useNotificationSummary() {
  const enabled = useModuleEnabled('notifications', 'notifications');
  return useQuery({
    queryKey: notificationsKeys.summary(),
    queryFn: () => api<NotificationSummary>('/notifications/summary'),
    enabled,
  });
}
