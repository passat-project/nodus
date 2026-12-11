import { useQuery } from '@tanstack/react-query';
import type { ProjectNodePreview } from '@nodus/contracts';

import { api, ApiError } from '../api-client.js';
import { projectsKeys } from './projects-list.js';

/** Ключи кэша компактных превью папок структуры (`GET /projects/nodes/:nodeId`, #1395). */
export const projectNodePreviewKeys = {
  detail: (nodeId: string) => [...projectsKeys.all, 'node-preview', nodeId] as const,
};

/**
 * Компактное превью папки структуры проекта для инлайн-ссылок `portal://project_node/<id>`
 * и их `HoverCard` (#1395). 404 не ретраится, чтобы недоступные/удалённые папки
 * мгновенно показывали нейтральную заглушку без лишней нагрузки на API.
 */
export function useProjectNodePreview(nodeId: string, enabled = true) {
  return useQuery({
    queryKey: projectNodePreviewKeys.detail(nodeId),
    queryFn: () => api<ProjectNodePreview>(`/projects/nodes/${nodeId}`),
    enabled: enabled && nodeId.length > 0,
    retry: (count, error) => !(error instanceof ApiError && error.status === 404) && count < 3,
    staleTime: 60_000,
  });
}
