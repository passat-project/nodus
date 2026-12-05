import { useQuery } from '@tanstack/react-query';
import type { KbSpaceListResponse } from '@nodus/contracts';

import { api } from '../api-client.js';
import { useAuthStore } from '../auth-store.js';
import { isDomainMocked } from './api-mock-config.js';

/**
 * Доступность модуля «База знаний» для кросс-фичевых потребителей (фильтр
 * `spaceIds` в окне `Ctrl+K`, #1253). Повторяет паттерн `projectsAvailable`
 * без кросс-фичевых импортов (I6: `app → features → shared`).
 */
export function kbAvailable(): boolean {
  if (isDomainMocked('kb')) return true;
  const modules = useAuthStore.getState().user?.modules;
  return modules?.includes('kb') ?? false;
}

/**
 * Лёгкий список доступных пользователю баз знаний (корпоративных и проектных)
 * для селектора `spaceIds` в фильтре поиска (#1253). Ключ совпадает с
 * `kbKeys.spacesList({})`, поэтому кэш автоматически переиспользуется и
 * инвалидируется мутациями модуля БЗ.
 */
export function useKbSpacesList(options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: ['kb', 'spaces', 'list', {}] as const,
    queryFn: () => api<KbSpaceListResponse>('/kb/spaces'),
    enabled: options.enabled ?? true,
    staleTime: 30_000,
  });
}
