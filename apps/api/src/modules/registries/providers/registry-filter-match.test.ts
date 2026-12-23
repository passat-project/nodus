import { describe, expect, it, vi } from 'vitest';
import type { AuthUser, FilterGroup } from '@nodus/contracts';

import { EMPTY_RESOLVED_ACTORS } from '../../../core/ports/filter-actor-resolver.port.js';
import type { FilterTreeEvalContext } from '../../../core/ports/filter-tree-eval.port.js';
import {
  buildRegistryMatchWhere,
  compileRegistryLookupFilter,
  countMatchingRegistryRows,
  filterMatchingRegistryRowIds,
} from './registry-filter-match.js';

const REG_ID = '11111111-1111-4111-8111-111111111111';
const ROW_1 = '22222222-2222-4222-8222-222222222222';
const ACTOR: AuthUser = {
  id: '33333333-3333-4333-8333-333333333333',
  email: 'a@nodus.by',
  displayName: 'Иванов',
  permissions: [],
};

const TREE: FilterGroup = {
  kind: 'group',
  logic: 'and',
  items: [{ kind: 'rule', field: 'author', op: 'in', value: [{ kind: 'me' }] }],
};

describe('registry-filter-match (#1749)', () => {
  it('compileRegistryLookupFilter компилирует filterTree и резолвит ActorToken', async () => {
    expect(await compileRegistryLookupFilter(undefined, new Map(), ACTOR)).toBeUndefined();
    const resolveTokens = vi.fn(async () => EMPTY_RESOLVED_ACTORS);
    const sql = await compileRegistryLookupFilter(TREE, new Map(), ACTOR, {
      resolveTokens,
    } as never);
    expect(sql).toBeDefined();
    expect(resolveTokens).toHaveBeenCalledTimes(1);
  });

  it('buildRegistryMatchWhere возвращает null при отсутствии реестра, архиве или запрете view', async () => {
    const registries = {
      findById: vi
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          id: REG_ID,
          archivedAt: new Date(),
          accessJson: {},
          appendOnly: false,
        })
        .mockResolvedValueOnce({ id: REG_ID, archivedAt: null, accessJson: {}, appendOnly: false }),
    };
    const access = {
      resolveActor: vi.fn(async () => ({ userId: ACTOR.id })),
      viewerAccessFor: vi.fn(() => ({ canView: false })),
      resolveVisibilityFilter: vi.fn(),
    };
    const baseCtx: FilterTreeEvalContext = {
      actor: ACTOR,
      defs: new Map(),
      resolvedActors: EMPTY_RESOLVED_ACTORS,
      registryId: REG_ID,
      filterTree: null,
    };

    expect(
      await buildRegistryMatchWhere(registries as never, access as never, {
        ...baseCtx,
        registryId: undefined,
      }),
    ).toBeNull();
    expect(await buildRegistryMatchWhere(registries as never, access as never, baseCtx)).toBeNull();
    expect(await buildRegistryMatchWhere(registries as never, access as never, baseCtx)).toBeNull();
    expect(await buildRegistryMatchWhere(registries as never, access as never, baseCtx)).toBeNull();
  });

  it('countMatchingRegistryRows и filterMatchingRegistryRowIds выполняют SQL поверх видимости', async () => {
    const registries = {
      findById: vi.fn(async () => ({
        id: REG_ID,
        archivedAt: null,
        accessJson: {},
        appendOnly: false,
      })),
    };
    const access = {
      resolveActor: vi.fn(async () => ({ userId: ACTOR.id })),
      viewerAccessFor: vi.fn(() => ({ canView: true })),
      resolveVisibilityFilter: vi.fn(async () => ({ hiddenProjectIds: [], hiddenTaskIds: [] })),
    };
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ count: 4 }])
      .mockResolvedValueOnce([{ id: ROW_1 }]);
    const prisma = { $queryRaw: queryRaw };
    const ctx: FilterTreeEvalContext & { filterTree: FilterGroup } = {
      actor: ACTOR,
      defs: new Map(),
      resolvedActors: EMPTY_RESOLVED_ACTORS,
      registryId: REG_ID,
      filterTree: TREE,
    };

    expect(await countMatchingRegistryRows(prisma, registries as never, access as never, ctx)).toBe(
      4,
    );
    expect(
      await filterMatchingRegistryRowIds(prisma, registries as never, access as never, [], ctx),
    ).toEqual(new Set());
    const ids = await filterMatchingRegistryRowIds(
      prisma,
      registries as never,
      access as never,
      [ROW_1],
      ctx,
    );
    expect([...ids]).toEqual([ROW_1]);
  });
});
