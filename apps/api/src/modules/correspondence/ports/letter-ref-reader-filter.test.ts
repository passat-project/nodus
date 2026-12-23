import { describe, expect, it, vi } from 'vitest';
import { Permission, type FilterGroup } from '@nodus/contracts';

import { EMPTY_RESOLVED_ACTORS } from '../../../core/ports/filter-actor-resolver.port.js';
import type { FilterTreeEvalContext } from '../../../core/ports/filter-tree-eval.port.js';
import { LetterRefReaderProvider } from './letter-ref-reader.provider.js';

const ACTOR_ID = '11111111-1111-4111-8111-111111111111';
const REC_1 = '22222222-2222-4222-8222-222222222222';
const REC_2 = '33333333-3333-4333-8333-333333333333';

function makeCtx(
  filterTree: FilterGroup | null = null,
  permissions: string[] = [],
): FilterTreeEvalContext {
  return {
    actor: { id: ACTOR_ID, permissions },
    defs: new Map(),
    resolvedActors: EMPTY_RESOLVED_ACTORS,
    filterTree,
  };
}

describe('LetterRefReaderProvider: filterTree (#1749)', () => {
  it('учитывает конфиденциальность в countMatchingFilter и filterMatchingIds', async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ count: 3 }])
      .mockResolvedValueOnce([{ count: 7 }])
      .mockResolvedValueOnce([{ id: REC_1 }]);
    const visibility = {
      visibleLetterIds: vi
        .fn()
        .mockResolvedValueOnce(new Set())
        .mockResolvedValueOnce(new Set([REC_1])),
    };
    const projects = { freshViewScopeFor: vi.fn(async () => ({ hiddenProjectIds: [] })) };
    const provider = new LetterRefReaderProvider(
      { $queryRaw: queryRaw } as never,
      visibility as never,
      projects as never,
    );
    const tree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: 'subject', op: 'contains', value: 'Акт' }],
    };

    expect(await provider.countMatchingFilter(makeCtx(tree, []))).toBe(3);
    expect(
      await provider.countMatchingFilter(
        makeCtx(tree, [Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL]),
      ),
    ).toBe(7);
    expect(await provider.filterMatchingIds([], { ...makeCtx(tree), filterTree: tree })).toEqual(
      new Set(),
    );
    expect(
      await provider.filterMatchingIds([REC_1], { ...makeCtx(tree), filterTree: tree }),
    ).toEqual(new Set());
    const ids = await provider.filterMatchingIds([REC_1, REC_2], {
      ...makeCtx(tree),
      filterTree: tree,
    });
    expect([...ids]).toEqual([REC_1]);
  });
});
