import { useContext } from 'react';
import { keepPreviousData, QueryClient, QueryClientContext, useQuery } from '@tanstack/react-query';
import {
  PAGINATION_MAX_LIMIT,
  type FilterGroup,
  type Paginated,
  type UserListItem,
} from '@nodus/contracts';

import { api } from '../api-client.js';
import { filterTreeHasRuleField } from '../custom-fields/filter-tree-sanitize.js';

/** Запасной клиент для изолированных unit-тестов без `QueryClientProvider`. */
const FALLBACK_QUERY_CLIENT = new QueryClient();

/** Предохранитель цикла добора страниц (50 × 100 = 5000 сотрудников). */
const USERS_MAX_PAGES = 50;

/** Параметры серверной фильтрации списка сотрудников (`GET /directory/users`, #1319, #1749). */
export interface FilteredUsersParams {
  search?: string;
  filterTree?: FilterGroup | null;
  viewId?: string;
}

/**
 * Постраничная загрузка отфильтрованного списка сотрудников с сервера.
 * Вынесено отдельно от `users-list.ts`, чтобы потребители `PeoplePicker` не
 * зависели от частичных `vi.mock('.../users-list.js')` в тестах.
 */
async function fetchFilteredUsers(
  filter: FilteredUsersParams,
  signal?: AbortSignal,
): Promise<Paginated<UserListItem>> {
  const items: UserListItem[] = [];
  let cursor: string | null = null;
  // По умолчанию показываем только активных, но если `filterTree` явно фильтрует по `status`
  // (например, «Уволенные»), не перебиваем правило параметром `status=active`.
  const hasExplicitStatus = filterTreeHasRuleField(filter.filterTree, 'status');
  for (let page = 0; page < USERS_MAX_PAGES; page += 1) {
    if (signal?.aborted) break;
    const params = new URLSearchParams({ limit: String(PAGINATION_MAX_LIMIT) });
    if (!hasExplicitStatus) params.set('status', 'active');
    if (cursor) params.set('cursor', cursor);
    if (filter.search) params.set('search', filter.search);
    if (filter.filterTree) params.set('filterTree', JSON.stringify(filter.filterTree));
    if (filter.viewId) params.set('viewId', filter.viewId);
    const result: Paginated<UserListItem> = await api<Paginated<UserListItem>>(
      `/directory/users?${params}`,
      { signal },
    );
    items.push(...result.items);
    cursor = result.nextCursor;
    if (!cursor) break;
  }
  return { items, nextCursor: null };
}

/**
 * Список сотрудников с серверной фильтрацией (`filterTree` / `viewId`, #1319, #1749).
 * Префикс ключа совпадает с `['directory', 'users']`, поэтому общая инвалидация
 * справочника сотрудников автоматически обновляет и отфильтрованный срез.
 */
export function useFilteredUsersList(
  filter: FilteredUsersParams,
  options: { enabled?: boolean } = {},
) {
  const client = useContext(QueryClientContext);
  return useQuery(
    {
      queryKey: ['directory', 'users', 'filtered', filter] as const,
      queryFn: ({ signal }) => fetchFilteredUsers(filter, signal),
      enabled: Boolean(client) && (options.enabled ?? true),
      placeholderData: keepPreviousData,
      staleTime: 60_000,
    },
    client ?? FALLBACK_QUERY_CLIENT,
  );
}
