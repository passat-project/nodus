import { describe, expect, it, vi } from 'vitest';
import type { FilterGroup } from '@nodus/contracts';

import { EMPTY_RESOLVED_ACTORS } from '../../../core/ports/filter-actor-resolver.port.js';
import type { FilterTreeEvalContext } from '../../../core/ports/filter-tree-eval.port.js';
import { EmployeeFieldValuesProvider } from './employee-field-values.provider.js';

const ACTOR_ID = '11111111-1111-4111-8111-111111111111';
const REC_1 = '22222222-2222-4222-8222-222222222222';

function makeCtx(filterTree: FilterGroup | null = null): FilterTreeEvalContext {
  return {
    actor: { id: ACTOR_ID, permissions: [] },
    defs: new Map(),
    resolvedActors: EMPTY_RESOLVED_ACTORS,
    filterTree,
  };
}

describe('EmployeeFieldValuesProvider: multiple и filterTree (#1748/#1749)', () => {
  it('считает мультизначения и оценивает filterTree по сотрудникам', async () => {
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
    expect(await provider.countMatchingFilter(makeCtx(tree))).toBe(10);
    expect(await provider.filterMatchingIds([], { ...makeCtx(tree), filterTree: tree })).toEqual(
      new Set(),
    );
    const ids = await provider.filterMatchingIds([REC_1], { ...makeCtx(tree), filterTree: tree });
    expect([...ids]).toEqual([REC_1]);
  });
});
