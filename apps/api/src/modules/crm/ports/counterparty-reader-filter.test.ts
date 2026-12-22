import { describe, expect, it, vi } from 'vitest';
import type { FilterGroup } from '@nodus/contracts';

import { EMPTY_RESOLVED_ACTORS } from '../../../core/ports/filter-actor-resolver.port.js';
import type { FilterTreeEvalContext } from '../../../core/ports/filter-tree-eval.port.js';
import { CounterpartyReaderProvider } from './counterparty-reader.provider.js';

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

describe('CounterpartyReaderProvider: filterTree (#1749)', () => {
  it('считает и фильтрует контрагентов с дефолтным исключением архива', async () => {
    const noPrisma = new CounterpartyReaderProvider({} as never, {} as never, undefined);
    expect(await noPrisma.countMatchingFilter(makeCtx())).toBe(0);

    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ count: 6 }])
      .mockResolvedValueOnce([{ count: 2 }])
      .mockResolvedValueOnce([{ id: REC_1 }]);
    const provider = new CounterpartyReaderProvider(
      {} as never,
      {} as never,
      { $queryRaw: queryRaw } as never,
    );
    const tree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: 'shortName', op: 'contains', value: 'ООО' }],
    };

    expect(await provider.countMatchingFilter(makeCtx())).toBe(6);
    expect(await provider.countMatchingFilter(makeCtx(tree))).toBe(2);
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
