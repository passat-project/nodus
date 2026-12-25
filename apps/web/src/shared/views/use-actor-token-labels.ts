import { QueryClient, QueryClientContext, useQueries } from '@tanstack/react-query';
import { useContext, useMemo } from 'react';
import {
  isActorToken,
  PAGINATION_MAX_LIMIT,
  Permission,
  type ActorToken,
  type DepartmentNode,
  type Paginated,
  type Role,
  type UserListItem,
} from '@nodus/contracts';

import { api } from '../api-client.js';
import { useAuthStore } from '../auth-store.js';
import { isFilterConditionValue, type FilterState } from './list-filters.js';

/** Стабильная пустая карта подписей при отсутствии недостающих справочных данных. */
const EMPTY_ACTOR_LABELS: Readonly<Record<string, string>> = {};
/** Безопасный фолбэк-клиент для изолированных unit-тестов без `QueryClientProvider` (`queries` всегда пуст). */
const FALLBACK_QUERY_CLIENT = new QueryClient();
/** Предохранитель страниц справочника пользователей (идентичен `users-list.ts`). */
const USERS_MAX_PAGES = 50;

/** Загружает весь справочник сотрудников постранично (включая уволенных) для единого кэша `['directory', 'users']` (#1873). */
async function fetchAllUsersForLabels(): Promise<Paginated<UserListItem>> {
  const items: UserListItem[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < USERS_MAX_PAGES; page += 1) {
    const params = new URLSearchParams({
      limit: String(PAGINATION_MAX_LIMIT),
      includeInactive: 'true',
    });
    if (cursor) params.set('cursor', cursor);
    const result = await api<Paginated<UserListItem>>(`/directory/users?${params}`);
    items.push(...result.items);
    cursor = result.nextCursor;
    if (!cursor) break;
  }
  return { items, nextCursor: null };
}

/** Обходит дерево подразделений и записывает имена в словарь подписей (`dept:*` и `head:*`). */
function collectDepartmentLabels(nodes: readonly DepartmentNode[], out: Record<string, string>) {
  for (const node of nodes) {
    out[`dept:${node.id}`] = node.name;
    out[`head:${node.id}`] = node.name;
    if (node.children.length > 0) collectDepartmentLabels(node.children, out);
  }
}

/** Извлекает из `FilterState` признаки необходимости догрузки справочников для токенов без подписей. */
function detectMissingActorKinds(filters: FilterState): {
  needsUsers: boolean;
  needsDepts: boolean;
  needsRoles: boolean;
} {
  let needsUsers = false;
  let needsDepts = false;
  let needsRoles = false;

  const inspectToken = (token: ActorToken, labels?: Readonly<Record<string, string>>) => {
    switch (token.kind) {
      case 'user':
        if (!labels?.[`user:${token.id}`] && !labels?.[token.id]) needsUsers = true;
        break;
      case 'department':
        if (!labels?.[`dept:${token.id}`] && !labels?.[token.id]) needsDepts = true;
        break;
      case 'department_head':
        if (!labels?.[`head:${token.id}`] && !labels?.[token.id]) needsDepts = true;
        break;
      case 'role':
        if (!labels?.[`role:${token.id}`] && !labels?.[token.id]) needsRoles = true;
        break;
      case 'me':
        break;
    }
  };

  for (const val of Object.values(filters)) {
    if (!isFilterConditionValue(val) || val.value === undefined) continue;
    if (Array.isArray(val.value)) {
      for (const item of val.value) {
        if (isActorToken(item)) inspectToken(item, val.labels);
      }
    } else if (isActorToken(val.value)) {
      inspectToken(val.value, val.labels);
    }
  }

  return { needsUsers, needsDepts, needsRoles };
}

/**
 * Подгружает и собирает актуальные человекочитаемые подписи для `ActorToken` в активных
 * фильтрах (например, после загрузки сохранённого вида или применения из расширенного конструктора,
 * когда серверное AST-дерево не хранит кэш подписей `labels`).
 * Использует `useQueries` с теми же ключами кэша, чтобы не ломать тесты с частичными моками API-хуков
 * или без `QueryClientProvider`.
 */
export function useActorTokenLabels(filters: FilterState): Readonly<Record<string, string>> {
  const qc = useContext(QueryClientContext);
  const permissions = useAuthStore((state) => state.user?.permissions);
  const canSeeOrg = (permissions ?? []).includes(Permission.DIRECTORY_READ);
  const { needsUsers, needsDepts, needsRoles } = useMemo(
    () => detectMissingActorKinds(filters),
    [filters],
  );

  // Планируем только недостающие запросы и только при наличии `QueryClientProvider`.
  const queryPlan = useMemo(() => {
    const plan: Array<{
      slot: 'users' | 'depts' | 'roles';
      queryKey: readonly string[];
      queryFn: () => Promise<unknown>;
      staleTime: number;
    }> = [];
    if (!qc) return plan;
    if (needsUsers) {
      plan.push({
        slot: 'users',
        queryKey: ['directory', 'users'] as const,
        queryFn: fetchAllUsersForLabels,
        staleTime: 5 * 60_000,
      });
    }
    if (canSeeOrg && needsDepts) {
      plan.push({
        slot: 'depts',
        queryKey: ['directory', 'departments', 'management'] as const,
        queryFn: () => api<DepartmentNode[]>('/directory/departments/tree?kind=management'),
        staleTime: 60_000,
      });
    }
    if (canSeeOrg && needsRoles) {
      plan.push({
        slot: 'roles',
        queryKey: ['roles', 'list'] as const,
        queryFn: () => api<Role[]>('/directory/roles'),
        staleTime: 5 * 60_000,
      });
    }
    return plan;
  }, [canSeeOrg, needsDepts, needsRoles, needsUsers, qc]);

  const results = useQueries(
    {
      queries: queryPlan.map(({ queryKey, queryFn, staleTime }) => ({
        queryKey,
        queryFn,
        staleTime,
      })),
      combine: (items) => items.map((r) => r.data),
    },
    qc ?? FALLBACK_QUERY_CLIENT,
  );

  const usersData = useMemo(() => {
    const idx = queryPlan.findIndex((item) => item.slot === 'users');
    return idx >= 0 ? (results[idx] as Paginated<UserListItem> | undefined) : undefined;
  }, [queryPlan, results]);
  const deptsData = useMemo(() => {
    const idx = queryPlan.findIndex((item) => item.slot === 'depts');
    return idx >= 0 ? (results[idx] as DepartmentNode[] | undefined) : undefined;
  }, [queryPlan, results]);
  const rolesData = useMemo(() => {
    const idx = queryPlan.findIndex((item) => item.slot === 'roles');
    return idx >= 0 ? (results[idx] as Role[] | undefined) : undefined;
  }, [queryPlan, results]);

  return useMemo(() => {
    if (!usersData && !deptsData && !rolesData) return EMPTY_ACTOR_LABELS;
    const labels: Record<string, string> = {};
    let hasEntries = false;
    if (usersData?.items) {
      for (const user of usersData.items) {
        labels[`user:${user.id}`] = user.displayName;
        hasEntries = true;
      }
    }
    if (deptsData) {
      collectDepartmentLabels(deptsData, labels);
      if (deptsData.length > 0) hasEntries = true;
    }
    if (rolesData) {
      for (const role of rolesData) {
        labels[`role:${role.id}`] = role.name;
        hasEntries = true;
      }
    }
    return hasEntries ? labels : EMPTY_ACTOR_LABELS;
  }, [deptsData, rolesData, usersData]);
}
