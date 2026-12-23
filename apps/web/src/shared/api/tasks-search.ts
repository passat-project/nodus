import { useQuery } from '@tanstack/react-query';
import type { FilterGroup, Paginated, TaskListItem } from '@nodus/contracts';

import { api } from '../api-client.js';
import { tasksKeys } from './tasks-keys.js';

/** Поиск задач (палитра Ctrl+K, пикер ссылок): серверный фильтр по титулу/
 *  номеру и опциональному `filterTree` атрибута (#1749). */
export function useTasksSearch(
  q: string,
  options: { enabled?: boolean; filterTree?: FilterGroup | null } = {},
) {
  const treeKey =
    options.filterTree && options.filterTree.items.length > 0
      ? JSON.stringify(options.filterTree)
      : '';
  const enabled = options.enabled ?? q.length > 0;
  return useQuery({
    queryKey: treeKey ? [...tasksKeys.search(q), treeKey] : tasksKeys.search(q),
    queryFn: () => {
      const qs = new URLSearchParams({ limit: '20' });
      if (q) qs.set('search', q);
      if (treeKey) {
        qs.set('scope', 'all');
        qs.set('filterTree', treeKey);
      }
      return api<Paginated<TaskListItem>>(`/tasks?${qs.toString()}`);
    },
    enabled,
  });
}
