import { filterGroupSchema, type UserListItem } from '@nodus/contracts';

import { evalMockFilterTree } from '../../../../shared/mocks/data/mock-filter-tree-eval.js';
import { demoUserCards } from '../../../../shared/mocks/data/users.js';

/** Применяет дефолтное скрытие неактивных, поиск и `filterTree` в MSW-моке `GET /directory/users` (#1749, #1873). */
export function filterMockUsersByQuery(
  items: readonly UserListItem[],
  query: { status?: string; includeInactive?: boolean; search?: string } | undefined,
  rawTree: string | null,
  actorId: string,
): UserListItem[] {
  let result = [...items];
  const hasTreeStatus = Boolean(rawTree && rawTree.includes('"field":"status"'));
  if (query?.status) {
    result = result.filter((u) => u.status === query.status);
  } else if (!query?.includeInactive && !hasTreeStatus) {
    result = result.filter((u) => u.status === 'active');
  }
  if (query?.search) {
    const needle = query.search.toLowerCase();
    result = result.filter((u) => `${u.displayName} ${u.email}`.toLowerCase().includes(needle));
  }
  return filterMockUsersByTree(result, rawTree, actorId);
}

/**
 * Применяет сериализованный query-параметр `filterTree` к списку сотрудников в MSW-моках (#1749).
 */
export function filterMockUsersByTree(
  items: readonly UserListItem[],
  rawTree: string | null,
  actorId: string,
): UserListItem[] {
  if (!rawTree) return [...items];
  try {
    const parsed = filterGroupSchema.safeParse(JSON.parse(rawTree));
    if (!parsed.success) return [...items];
    return items.filter((u) => {
      const card = demoUserCards.find((c) => c.id === u.id);
      return evalMockFilterTree(
        parsed.data,
        (field) => {
          if (field.startsWith('cf.')) return card?.customFields[field.slice(3)];
          if (field === 'department') return u.departmentId;
          if (field === 'position') return u.positionId;
          if (field === 'manager') return u.managerId;
          if (field === 'status') return u.status;
          if (field === 'fullName') return u.displayName;
          if (field === 'email') return u.email;
          return undefined;
        },
        actorId,
      );
    });
  } catch {
    return [...items];
  }
}
