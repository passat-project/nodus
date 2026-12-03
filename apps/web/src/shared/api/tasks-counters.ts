import { useQuery } from '@tanstack/react-query';
import type { TaskCounters } from '@nodus/contracts';

import { api } from '../api-client.js';
import { useAuthStore } from '../auth-store.js';
import { isDomainMocked } from './api-mock-config.js';
import { tasksKeys } from './tasks-keys.js';

/**
 * Счётчик задач «Мои действия» (`GET /tasks/counters`, #438):
 * - `actionRequired` — бейдж на значке «Задачи» в левой рейке.
 *
 * Живёт в `shared/api`, чтобы `NodeRail` не тянул фичу задач (I6).
 * Учитывает флаг модуля `tasks` (I10); обновляется автоматически по WS
 * (`task.holders_changed` и событиям задач) и мутациям задач.
 */
export function useTaskCounters() {
  const authenticated = useAuthStore((s) => Boolean(s.user));
  const modules = useAuthStore((s) => s.user?.modules);
  const enabled = authenticated && (isDomainMocked('tasks') || Boolean(modules?.includes('tasks')));
  return useQuery({
    queryKey: tasksKeys.counters(),
    queryFn: () => api<TaskCounters>('/tasks/counters'),
    enabled,
    staleTime: 30_000,
    retry: false,
  });
}
