import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { api } from '../../../shared/api-client.js';
import { projectsKeys } from '../../../shared/api/projects-list.js';

/**
 * «Я открывал проект» (#1416): открытие карточки гасит серую точку
 * автоматической смены стадии на левой рейке. Один POST на открытие;
 * ошибки глушатся, чтобы не мешать работе карточки.
 */
export function useMarkProjectViewed(projectId: string) {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!projectId || projectId.startsWith('temp-')) return;
    let cancelled = false;
    void api<void>(`/projects/${projectId}/view`, { method: 'POST' })
      .then(() => {
        if (cancelled) return;
        void queryClient.invalidateQueries({ queryKey: projectsKeys.counters() });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [queryClient, projectId]);
}
