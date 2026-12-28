import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { PAGINATION_MAX_LIMIT } from '@nodus/contracts';
import type { FilterGroup, Paginated, UserListItem } from '@nodus/contracts';

import { api } from '../api-client.js';
import { filterTreeHasRuleField } from '../custom-fields/filter-tree-sanitize.js';

/** Справочник людей — ОДИН запрос на продукт, ключ shared (потребители:
 *  журнал сотрудников, фильтры и пикеры задач/проектов, палитра Ctrl+K).
 *  Ключ совпадает с directoryKeys.users() — общий кэш. */
export const usersListKey = ['directory', 'users'] as const;

/** Поверхность серверного поиска людей: у каждой свой лимит/фильтр запроса,
 *  поэтому кэши поверхностей раздельны (один q ≠ один ответ). */
export type UsersSearchScope = 'search' | 'add-members' | 'mention-autocomplete';

/** Параметры серверной фильтрации списка сотрудников (`GET /directory/users`, #1319). */
export interface UsersListFilterParams {
  search?: string;
  filterTree?: FilterGroup | null;
  viewId?: string;
  /** Включить уволенных и приглашённых (по умолчанию сервер отдаёт только `active`, #1873). */
  includeInactive?: boolean;
}

/** Фабрика ключей справочника людей (канон patterns.md: ключи только через
 *  factory). Все ключи — под базовым usersListKey: инвалидация справочника
 *  префиксом задевает и полный список, и поиски поверхностей. */
export const usersKeys = {
  all: usersListKey,
  search: (scope: UsersSearchScope, q: string, filterKey = '') =>
    filterKey
      ? ([...usersListKey, scope, q, filterKey] as const)
      : ([...usersListKey, scope, q] as const),
  filtered: (params: UsersListFilterParams) => [...usersListKey, 'filtered', params] as const,
};

/** Предохранитель цикла добора: 50 страниц × 100 = 5000 человек — на порядок
 *  выше штата; сервер, вернувший «вечный» курсор, не повесит вкладку. */
const USERS_MAX_PAGES = 50;

/** Весь справочник постранично (limit=100, цикл по nextCursor): потребители
 *  читают `items` как полный список, nextCursor результата — всегда null. */
export async function fetchAllUsers(
  filter?: UsersListFilterParams,
): Promise<Paginated<UserListItem>> {
  const items: UserListItem[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < USERS_MAX_PAGES; page += 1) {
    const params = new URLSearchParams({ limit: String(PAGINATION_MAX_LIMIT) });
    if (cursor) params.set('cursor', cursor);
    if (filter?.search) params.set('search', filter.search);
    if (filter?.includeInactive) params.set('includeInactive', 'true');
    if (filter?.filterTree) params.set('filterTree', JSON.stringify(filter.filterTree));
    if (filter?.viewId) params.set('viewId', filter.viewId);
    const result: Paginated<UserListItem> = await api<Paginated<UserListItem>>(
      `/directory/users?${params}`,
    );
    items.push(...result.items);
    cursor = result.nextCursor;
    if (!cursor) break;
  }
  return { items, nextCursor: null };
}

/** Поиск активных сотрудников для пикеров (серверный фильтр по ФИО/email —
 *  живой ввод не фильтрует полный справочник на каждый символ); пустой
 *  запрос — первая страница справочника. Поддерживает `filterTree` (#1749). */
export function useUsersSearch(
  search: string,
  options: { enabled?: boolean; filterTree?: FilterGroup | null } = {},
) {
  const q = search.trim();
  const filterKey = options.filterTree ? JSON.stringify(options.filterTree) : '';
  const hasExplicitStatus = filterTreeHasRuleField(options.filterTree, 'status');
  return useQuery({
    queryKey: usersKeys.search('search', q, filterKey),
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ limit: '30' });
      // Не навязываем `status=active`, если `filterTree` явно фильтрует по статусу сотрудника (#1749).
      if (!hasExplicitStatus) params.set('status', 'active');
      if (q) params.set('search', q);
      if (options.filterTree) params.set('filterTree', filterKey);
      return api<Paginated<UserListItem>>(`/directory/users?${params}`, { signal });
    },
    enabled: options.enabled ?? true,
    // `keepPreviousData` предотвращает мигание ложного «Ничего не найдено» в формах
    // корреспонденции (`AddresseeField`, `ConfirmActorSection`), а `PeoplePicker`
    // отдельно скрывает устаревшие данные по `isFetching && isPlaceholderData` (#1968).
    placeholderData: keepPreviousData,
    staleTime: 2 * 60_000,
  });
}

/** Справочник ЦЕЛИКОМ на клиенте (~170 человек — канон «малый справочник
 *  целиком»): добор всех страниц с `includeInactive=true`, чтобы резолв имён
 *  уволенных в карточках, истории, фильтрах и структуре не терял людей (#1873). */
export function useUsersList(options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: usersListKey,
    queryFn: () => fetchAllUsers({ includeInactive: true }),
    enabled: options.enabled ?? true,
    // Малый справочник (~170 чел.) редко меняется; мутации/WS инвалидируют явно (#1431).
    staleTime: 5 * 60_000,
  });
}

/** Список сотрудников с серверной фильтрацией (`filterTree` / `viewId`, #1319). */
export function useFilteredUsersList(
  filter: UsersListFilterParams,
  options: { enabled?: boolean } = {},
) {
  return useQuery({
    queryKey: usersKeys.filtered(filter),
    queryFn: () => fetchAllUsers(filter),
    enabled: options.enabled ?? true,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
}

/** Только активные сотрудники — для пикеров назначения, фильтров и участников
 *  (#101): приглашённые и уволенные не должны предлагаться к выбору.
 *  Список сотрудников и заголовки карточек остаются на полном `useUsersList`. */
export function useActiveUsersList(options: { enabled?: boolean } = {}) {
  const query = useUsersList(options);
  const data = useMemo(
    () =>
      query.data
        ? { ...query.data, items: query.data.items.filter((user) => user.status === 'active') }
        : query.data,
    [query.data],
  );
  return { ...query, data };
}
