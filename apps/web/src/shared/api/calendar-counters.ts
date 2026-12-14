import { useQuery } from '@tanstack/react-query';
import type { CalendarCounters } from '@nodus/contracts';

import { api } from '../api-client.js';
import { useAuthStore } from '../auth-store.js';
import { calendarKeys } from '../calendar/calendar-keys.js';
import { isDomainMocked } from './api-mock-config.js';

/**
 * Счётчики раздела «Календарь» (`GET /calendar/counters`, #1495, #1416):
 * - `buckets` — суммарный 4-уровневый бейдж на пункт «Календарь» левой рейки и мобильного меню;
 * - `invitations` — бейдж на вкладке «Календарь» и кнопке «Приглашения»;
 * - `requests` — бейдж на вкладке «Ресурсы» и кнопке «Заявки»;
 * - `canReviewRequests` — видимость кнопки «Заявки» и защита от лишней WS-инвалидации.
 *
 * Живёт в `shared/api`, чтобы `NodeRail`, `TopBar` и `MobileMenuPage` не тянули фичу
 * календаря (I6). При выключенном флаге `calendar` (I10) запросов не выполняет.
 */
export function useCalendarCounters() {
  const authenticated = useAuthStore((s) => Boolean(s.user));
  const modules = useAuthStore((s) => s.user?.modules);
  const enabled =
    authenticated && (isDomainMocked('calendar') || Boolean(modules?.includes('calendar')));
  return useQuery({
    queryKey: calendarKeys.counters(),
    queryFn: () => api<CalendarCounters>('/calendar/counters'),
    enabled,
    staleTime: 30_000,
    retry: false,
  });
}
