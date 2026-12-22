import { filterGroupSchema, type UserListItem } from '@nodus/contracts';

import { evalMockFilterTree } from '../../../../shared/mocks/data/mock-filter-tree-eval.js';
import { demoUserCards } from '../../../../shared/mocks/data/users.js';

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
