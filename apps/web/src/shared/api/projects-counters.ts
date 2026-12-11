import { useQuery } from '@tanstack/react-query';
import type { ProjectCounters } from '@nodus/contracts';

import { api } from '../api-client.js';
import { useAuthStore } from '../auth-store.js';
import { isDomainMocked } from './api-mock-config.js';
import { projectsKeys } from './projects-list.js';

/**
 * Счётчики раздела «Проекты» (`GET /projects/counters`, #1416):
 * - `actionRequired` — проекты, ожидающие ручной кнопки руководства;
 * - `buckets` — 4-уровневый индикатор на левой рейке и в мобильной навигации.
 *
 * Живёт в `shared/api`, чтобы `NodeRail` не тянул фичу проектов (I6).
 * Учитывает флаг модуля `projects` (I10); обновляется по WS (`project.holders_changed`).
 */
export function useProjectCounters() {
  const authenticated = useAuthStore((s) => Boolean(s.user));
  const modules = useAuthStore((s) => s.user?.modules);
  const enabled =
    authenticated && (isDomainMocked('projects') || Boolean(modules?.includes('projects')));
  return useQuery({
    queryKey: projectsKeys.counters(),
    queryFn: () => api<ProjectCounters>('/projects/counters'),
    enabled,
    staleTime: 30_000,
    retry: false,
  });
}
