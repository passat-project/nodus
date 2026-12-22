import { describe, expect, it, vi } from 'vitest';
import type { FilterGroup } from '@nodus/contracts';

import { EMPTY_RESOLVED_ACTORS } from '../../../core/ports/filter-actor-resolver.port.js';
import {
  filterTreeHasField,
  type FilterTreeEvalContext,
} from '../../../core/ports/filter-tree-eval.port.js';
import {
  countMatchingNodes,
  countMatchingProjects,
  filterMatchingNodeIds,
  filterMatchingProjectIds,
} from './project-filter-match.js';
import {
  asValues,
  effectiveProjectValues,
  toNodeContext,
  toProjectContext,
  uniqueNodes,
} from './project-reader.mappers.js';

const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';
const N1 = '33333333-3333-4333-8333-333333333333';

function makeCtx(filterTree: FilterGroup | null = null): FilterTreeEvalContext {
  return {
    actor: { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', permissions: [] },
    defs: new Map(),
    resolvedActors: EMPTY_RESOLVED_ACTORS,
    filterTree,
  };
}

describe('filterTreeHasField (#1749)', () => {
  it('находит поле на верхнем уровне и во вложенной группе', () => {
    expect(filterTreeHasField(undefined, 'archived')).toBe(false);
    expect(
      filterTreeHasField(
        {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'archived', op: 'eq', value: false }],
        },
        'archived',
      ),
    ).toBe(true);
    expect(
      filterTreeHasField(
        {
          kind: 'group',
          logic: 'and',
          items: [
            {
              kind: 'group',
              logic: 'or',
              items: [{ kind: 'rule', field: 'status', op: 'eq', value: 'active' }],
            },
          ],
        },
        'status',
      ),
    ).toBe(true);
    expect(
      filterTreeHasField(
        {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'name', op: 'contains', value: 'abc' }],
        },
        'archived',
      ),
    ).toBe(false);
  });
});

describe('project-filter-match (#1749)', () => {
  it('countMatchingProjects и filterMatchingProjectIds работают поверх visibleProjectIds', async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ count: 5 }])
      .mockResolvedValueOnce([{ count: 2 }])
      .mockResolvedValueOnce([{ id: P1 }]);
    const prisma = { $queryRaw: queryRaw };

    expect(await countMatchingProjects(prisma, [], makeCtx())).toBe(0);
    expect(await countMatchingProjects(prisma, [P1, P2], makeCtx())).toBe(5);

    const tree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [
        { kind: 'rule', field: 'archived', op: 'eq', value: true },
        { kind: 'rule', field: 'name', op: 'contains', value: 'Цех' },
      ],
    };
    expect(await countMatchingProjects(prisma, [P1, P2], makeCtx(tree))).toBe(2);
    expect(
      await filterMatchingProjectIds(prisma, [], [P1], { ...makeCtx(tree), filterTree: tree }),
    ).toEqual(new Set());
    const matched = await filterMatchingProjectIds(prisma, [P1, P2], [P1, P2], {
      ...makeCtx(tree),
      filterTree: tree,
    });
    expect([...matched]).toEqual([P1]);
    expect(queryRaw).toHaveBeenCalledTimes(3);
  });

  it('countMatchingNodes и filterMatchingNodeIds работают поверх visibleProjectIds', async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ count: 3 }])
      .mockResolvedValueOnce([{ id: N1 }]);
    const prisma = { $queryRaw: queryRaw };
    const tree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: 'name', op: 'contains', value: 'КЖ' }],
    };

    expect(await countMatchingNodes(prisma, [], makeCtx())).toBe(0);
    expect(await countMatchingNodes(prisma, [P1], makeCtx(tree))).toBe(3);
    expect(
      await filterMatchingNodeIds(prisma, [], [N1], { ...makeCtx(tree), filterTree: tree }),
    ).toEqual(new Set());
    const matched = await filterMatchingNodeIds(prisma, [P1], [N1], {
      ...makeCtx(tree),
      filterTree: tree,
    });
    expect([...matched]).toEqual([N1]);
  });
});

describe('project-reader.mappers', () => {
  it('маппит контексты проекта, узла, дедуплицирует узлы и накладывает формулы', () => {
    const now = new Date('2026-01-01T00:00:00.000Z');
    expect(asValues(null)).toEqual({});
    expect(asValues({ a: 1 })).toEqual({ a: 1 });
    expect(
      effectiveProjectValues(
        { id: P1, name: 'П', color: 'blue', status: 'active', values: { a: 1 } } as never,
        { values: { b: 2 }, errors: {}, stale: new Set() } as never,
      ),
    ).toEqual({ a: 1, b: 2 });
    expect(
      toProjectContext({
        id: P1,
        name: 'П1',
        typeId: P2,
        portfolioId: null,
        customFields: { x: 'y' },
        createdAt: now,
      }),
    ).toMatchObject({ id: P1, values: { x: 'y' } });
    expect(
      toNodeContext({
        id: N1,
        projectId: P1,
        parentId: null,
        kindId: P2,
        name: 'Папка',
        customFields: null,
        createdAt: now,
      }),
    ).toMatchObject({ id: N1, values: {} });
    expect(uniqueNodes([{ id: '1' }, { id: '2' }, { id: '1' }])).toEqual([
      { id: '1' },
      { id: '2' },
    ]);
  });
});
