import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { api } from '../../../shared/api-client.js';
import { tasksKeys } from '../../../shared/api/tasks-keys.js';

/**
 * «Я открывал задачу» (#1416): открытие карточки гасит серую точку
 * наблюдателя на левой рейке и в переключателе ролей. Один POST на открытие;
 * ошибки глушатся, чтобы не мешать работе карточки.
 */
export function useMarkTaskViewed(taskId: string) {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!taskId || taskId.startsWith('temp-')) return;
    let cancelled = false;
    void api<void>(`/tasks/${taskId}/view`, { method: 'POST' })
      .then(() => {
        if (cancelled) return;
        void queryClient.invalidateQueries({ queryKey: tasksKeys.counters() });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [queryClient, taskId]);
}
