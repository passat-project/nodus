import { describe, expect, it, vi } from 'vitest';
import type { FilterGroup } from '@nodus/contracts';

import { EMPTY_RESOLVED_ACTORS } from '../../../core/ports/filter-actor-resolver.port.js';
import type { FilterTreeEvalContext } from '../../../core/ports/filter-tree-eval.port.js';
import { TaskRefReaderProvider } from './task-ref-reader.provider.js';

const ACTOR_ID = '11111111-1111-4111-8111-111111111111';
const REC_1 = '22222222-2222-4222-8222-222222222222';
const REC_2 = '33333333-3333-4333-8333-333333333333';

function makeCtx(filterTree: FilterGroup | null = null): FilterTreeEvalContext {
  return {
    actor: { id: ACTOR_ID, permissions: [] },
    defs: new Map(),
    resolvedActors: EMPTY_RESOLVED_ACTORS,
    filterTree,
  };
}

describe('TaskRefReaderProvider: filterTree (#1749)', () => {
  it('считает и фильтрует задачи поверх visibleTasksSql', async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ count: 8 }])
      .mockResolvedValueOnce([{ id: REC_1 }]);
    const viewers = {
      resolve: vi.fn(async () => ({
        id: ACTOR_ID,
        userId: ACTOR_ID,
        permissions: [],
        canViewAll: false,
        canViewConfidential: false,
        subordinateIds: [],
        managedProjectIds: [],
        visibleProjectIds: [],
        hiddenProjectIds: [],
        hiddenNodeIds: [],
      })),
    };
    const provider = new TaskRefReaderProvider(
      { $queryRaw: queryRaw } as never,
      {} as never,
      viewers as never,
    );
    const tree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: 'title', op: 'contains', value: 'Переработка' }],
    };

    expect(await provider.countMatchingFilter(makeCtx(tree))).toBe(8);
    expect(await provider.filterMatchingIds([], { ...makeCtx(tree), filterTree: tree })).toEqual(
      new Set(),
    );
    const ids = await provider.filterMatchingIds([REC_1, REC_2], {
      ...makeCtx(tree),
      filterTree: tree,
    });
    expect([...ids]).toEqual([REC_1]);
  });
});
