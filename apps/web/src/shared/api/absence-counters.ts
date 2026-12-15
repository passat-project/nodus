import { useQuery } from '@tanstack/react-query';
import type { AbsenceCounters } from '@nodus/contracts';

import { api } from '../api-client.js';
import { useAuthStore } from '../auth-store.js';
import { absencesKeys } from '../absences/absences-keys.js';
import { absencesAvailableForModules } from './absences-available.js';

/**
 * 4-уровневые счётчики модуля «Отсутствия» (`GET /absences/counters`, #1485):
 * - `buckets` — сумма `inbox` + `mine` для левой рейки («Компания»), вкладки
 *   «Отсутствия», мобильного меню и кнопки «Заявки»;
 * - `inbox` — очередь согласующего (0 без права `absence.approve`);
 * - `mine` — личные непросмотренные решения и приближающиеся планы;
 * - `canApprove` — видимость вкладки «Входящие» и анти-шторм WS-инвалидации.
 *
 * Живёт в `shared/api`, чтобы `NodeRail`, `TopBar` и `MobileMenuPage` не тянули
 * фичу `absences` (I6). При выключенном флаге `absences` (I10) запросов нет.
 */
export function useAbsenceCounters() {
  const authenticated = useAuthStore((s) => Boolean(s.user));
  const modules = useAuthStore((s) => s.user?.modules);
  const enabled = authenticated && absencesAvailableForModules(modules);
  return useQuery({
    queryKey: absencesKeys.counters(),
    queryFn: () => api<AbsenceCounters>('/absences/counters'),
    enabled,
    staleTime: 30_000,
    retry: false,
  });
}
