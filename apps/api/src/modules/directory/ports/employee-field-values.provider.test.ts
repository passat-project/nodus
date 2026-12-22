import { describe, expect, it, vi } from 'vitest';
import { Permission, type FilterGroup } from '@nodus/contracts';

import { EMPTY_RESOLVED_ACTORS } from '../../../core/ports/filter-actor-resolver.port.js';
import type { FilterTreeEvalContext } from '../../../core/ports/filter-tree-eval.port.js';
import { EmployeeFieldValuesProvider } from './employee-field-values.provider.js';

const ACTOR_ID = '11111111-1111-4111-8111-111111111111';
const REC_1 = '22222222-2222-4222-8222-222222222222';

function makeCtx(
  filterTree: FilterGroup | null = null,
  permissions: readonly string[] = [Permission.DIRECTORY_READ],
): FilterTreeEvalContext {
  return {
    actor: { id: ACTOR_ID, permissions },
    defs: new Map(),
    resolvedActors: EMPTY_RESOLVED_ACTORS,
    filterTree,
  };
}

describe('EmployeeFieldValuesProvider: multiple и filterTree (#1748/#1749)', () => {
  it('считает мультизначения и оценивает filterTree по сотрудникам (с проверкой DIRECTORY_READ)', async () => {
    const usersRepo = {
      countCustomFieldValues: vi.fn(async () => 4),
      countCustomFieldMultiValues: vi.fn(async () => 2),
    };
    const noPrisma = new EmployeeFieldValuesProvider(usersRepo as never, undefined);
    expect(await noPrisma.countMultiValues(REC_1)).toBe(2);
    expect(await noPrisma.countMatchingFilter(makeCtx())).toBe(0);

    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ count: 10 }])
      .mockResolvedValueOnce([{ id: REC_1 }]);
    const provider = new EmployeeFieldValuesProvider(
      usersRepo as never,
      { $queryRaw: queryRaw } as never,
    );
    const tree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: 'fullName', op: 'contains', value: 'Иван' }],
    };
    // Без права DIRECTORY_READ предпросмотр и валидация закрыты (0 / пустой Set, без обращения к БД).
    expect(await provider.countMatchingFilter(makeCtx(tree, []))).toBe(0);
    expect(
      await provider.filterMatchingIds([REC_1], { ...makeCtx(tree, []), filterTree: tree }),
    ).toEqual(new Set());
    expect(queryRaw).not.toHaveBeenCalled();

    expect(await provider.countMatchingFilter(makeCtx(tree))).toBe(10);
    expect(await provider.filterMatchingIds([], { ...makeCtx(tree), filterTree: tree })).toEqual(
      new Set(),
    );
    const ids = await provider.filterMatchingIds([REC_1], { ...makeCtx(tree), filterTree: tree });
    expect([...ids]).toEqual([REC_1]);
  });
});
