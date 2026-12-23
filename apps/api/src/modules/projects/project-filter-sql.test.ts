import { describe, expect, it, vi } from 'vitest';
import {
  actorTokenKey,
  ErrorCode,
  LIST_SYSTEM_FIELDS_BY_ENTITY,
  SYSTEM_FIELD_IDS,
  type AuthUser,
  type FilterGroup,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { filterTreeSql } from '../../core/lists/filter-tree-sql.js';
import type { ResolvedActorResult } from '../../core/ports/filter-actor-resolver.port.js';
import type { ListCfDef } from '../../core/lists/list-ext-sql.js';
import {
  collectStageIdsFromTrees,
  projectFilterSqlSpec,
  buildProjectTreeWhereSql,
} from './project-filter-sql.js';
import { ProjectsQueryService } from './projects-query.service.js';
import { buildProjectVisibleSql } from './projects-where.helper.js';
import { ProjectsRepository } from './projects.repository.js';

function textOf(sql: Prisma.Sql): string {
  return sql.strings.join('?');
}

const U1 = '00000000-0000-4000-8000-000000000001';
const U2 = '00000000-0000-4000-8000-000000000002';
const P1 = '10000000-0000-4000-8000-000000000001';
const TYPE1 = '20000000-0000-4000-8000-000000000001';
const STAGE1 = '30000000-0000-4000-8000-000000000001';
const STAGE1_COPY = '30000000-0000-4000-8000-000000000002';
const PF1 = '40000000-0000-4000-8000-000000000001';
const CF1 = '50000000-0000-4000-8000-000000000001';
const VIEW1 = '80000000-0000-4000-8000-000000000001';

const USER: AuthUser = {
  id: U1,
  email: 'u@nodus.by',
  displayName: 'User',
  permissions: [],
};

describe('projectFilterSqlSpec (#1319)', () => {
  it('покрывает все системные поля LIST_SYSTEM_FIELDS_BY_ENTITY.project + cf.*', () => {
    const defs = new Map<string, ListCfDef>([[CF1, { id: CF1, type: 'text', settings: {} }]]);
    const spec = projectFilterSqlSpec(defs, new Map([[STAGE1, [STAGE1, STAGE1_COPY]]]));
    expect(Object.keys(spec.fields).sort()).toEqual(
      [...LIST_SYSTEM_FIELDS_BY_ENTITY.project].sort(),
    );

    const resolved: ResolvedActorResult = {
      userIdsByToken: new Map([[actorTokenKey({ kind: 'me' }), [U1]]]),
      deptIdsByToken: new Map(),
    };
    const tree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [
        { kind: 'rule', field: 'code', op: 'contains', value: 'ПП-' },
        { kind: 'rule', field: 'name', op: 'eq', value: 'Корпус' },
        { kind: 'rule', field: 'type', op: 'eq', value: TYPE1 },
        { kind: 'rule', field: 'stage', op: 'eq', value: STAGE1 },
        { kind: 'rule', field: 'portfolio', op: 'empty' },
        { kind: 'rule', field: 'archived', op: 'eq', value: false },
        { kind: 'rule', field: 'manager', op: 'eq', value: { kind: 'me' } },
        { kind: 'rule', field: 'participant', op: 'in', value: [U2, { kind: 'me' }] },
        { kind: 'rule', field: 'createdAt', op: 'date_relative', value: { preset: 'today' } },
        { kind: 'rule', field: `cf.${CF1}`, op: 'eq', value: 'abc' },
      ],
    };

    const sql = filterTreeSql(tree, spec, resolved, new Date('2026-12-15T10:00:00.000Z'));
    const text = textOf(sql);
    expect(text).toContain('p.custom_fields ->> ?');
    expect(sql.values).toContain(SYSTEM_FIELD_IDS.projectCode);
    expect(text).toContain('p.name = ?::text');
    expect(text).toContain('p.type_id = ?::uuid');
    expect(text).toContain('p.stage_id = ANY(?::uuid[])');
    expect(sql.values).toContainEqual([STAGE1, STAGE1_COPY]);
    expect(text).toContain('p.portfolio_id IS NULL');
    expect(text).toContain('p.archived_at IS NULL');
    expect(text).toContain('p.manager_id = ANY(?::uuid[])');
    expect(text).toContain('EXISTS (');
    expect(text).toContain('FROM project_participants pp');
    expect(text).toContain('p.created_at >=');
    expect(text).toContain('p.custom_fields @>');
  });

  it('participant поддерживает ne/not_in/empty/not_empty, а archived — true/false/ne', () => {
    const spec = projectFilterSqlSpec(new Map());
    const notPart = textOf(
      filterTreeSql(
        {
          kind: 'group',
          logic: 'and',
          items: [
            { kind: 'rule', field: 'participant', op: 'not_in', value: [U1] },
            { kind: 'rule', field: 'archived', op: 'ne', value: false },
          ],
        },
        spec,
      ),
    );
    expect(notPart).toContain('NOT EXISTS');
    expect(notPart).toContain('p.archived_at IS NOT NULL');

    const emptyPart = textOf(
      filterTreeSql(
        {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'participant', op: 'empty' }],
        },
        spec,
      ),
    );
    expect(emptyPart).toContain('NOT EXISTS');
  });

  it('отклоняет чужое системное поле кодом 422 LIST_FIELD_INVALID', () => {
    const spec = projectFilterSqlSpec(new Map());
    expect(() =>
      filterTreeSql(
        {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'regNumber', op: 'eq', value: '1' }],
        },
        spec,
      ),
    ).toThrowError(
      expect.objectContaining({ code: ErrorCode.LIST_FIELD_INVALID, httpStatus: 422 }),
    );
  });

  it('collectStageIdsFromTrees собирает ID стадий из правил дерева', () => {
    const tree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [
        { kind: 'rule', field: 'stage', op: 'eq', value: STAGE1 },
        {
          kind: 'group',
          logic: 'or',
          items: [{ kind: 'rule', field: 'stage', op: 'in', value: [STAGE1, STAGE1_COPY] }],
        },
      ],
    };
    expect(collectStageIdsFromTrees([tree])).toEqual([STAGE1, STAGE1_COPY]);
  });

  it('buildProjectVisibleSql скрывает секретные проекты от не-участника и разрешает участнику / view_secret', () => {
    const noAccess = textOf(
      buildProjectVisibleSql({
        participantOf: null,
        roleSource: null,
        myProjectIds: [],
        seeAll: false,
      }),
    );
    expect(noAccess).toBe("p.visibility = 'open'");

    const participant = buildProjectVisibleSql({
      participantOf: U1,
      roleSource: ['member'],
      myProjectIds: [P1],
      seeAll: false,
    });
    expect(textOf(participant)).toContain("p.visibility = 'open' OR p.id = ANY(?::uuid[])");
    expect(textOf(participant)).toContain('pp.source = ANY(?::text[])');

    const admin = textOf(
      buildProjectVisibleSql({
        participantOf: null,
        roleSource: null,
        myProjectIds: [],
        seeAll: true,
      }),
    );
    expect(admin).toBe('true');
  });

  it('ProjectsQueryService.list резолвит viewId, ActorToken и stage-копии и применяет SQL-фильтр', async () => {
    const queryRaw = vi.fn().mockResolvedValue([{ id: P1 }]);
    const findMany = vi.fn().mockResolvedValue([]);
    const prisma = {
      $queryRaw: queryRaw,
      project: { findMany },
      projectParticipant: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const repo = new ProjectsRepository(prisma as never);
    vi.spyOn(repo, 'participantProjectIds').mockResolvedValue([P1]);

    const savedViews = {
      canView: vi.fn(),
      resolveFilterTree: vi.fn().mockResolvedValue({
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'portfolio', op: 'eq', value: PF1 }],
      } satisfies FilterGroup),
    };
    const actorResolver = {
      resolveTokens: vi.fn().mockResolvedValue({
        userIdsByToken: new Map([[actorTokenKey({ kind: 'me' }), [U1]]]),
        deptIdsByToken: new Map(),
      }),
    };
    const workflowBridge = {
      expandStageIdsBySource: vi.fn().mockResolvedValue([STAGE1, STAGE1_COPY]),
    };

    const service = new ProjectsQueryService(
      repo,
      { rowsOfProjects: vi.fn().mockResolvedValue([]) } as never,
      {} as never,
      { toListItems: vi.fn().mockResolvedValue([]) } as never,
      {} as never,
      undefined,
      workflowBridge as never,
      undefined,
      { definitions: vi.fn().mockResolvedValue([]) } as never,
      savedViews as never,
      actorResolver as never,
    );

    const filterTree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [
        { kind: 'rule', field: 'manager', op: 'eq', value: { kind: 'me' } },
        { kind: 'rule', field: 'stage', op: 'eq', value: STAGE1 },
      ],
    };
    await service.list(USER, {
      scope: 'mine',
      archived: 'exclude',
      limit: 20,
      viewId: VIEW1,
      filterTree,
    });

    expect(savedViews.resolveFilterTree).toHaveBeenCalledWith(VIEW1, 'project', USER);
    expect(actorResolver.resolveTokens).toHaveBeenCalledWith(USER, [{ kind: 'me' }]);
    expect(workflowBridge.expandStageIdsBySource).toHaveBeenCalledWith([STAGE1]);
    expect(queryRaw).toHaveBeenCalledTimes(1);
    const rawSql = queryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(textOf(rawSql)).toContain("p.visibility = 'open' OR p.id = ANY(?::uuid[])");
    expect(textOf(rawSql)).toContain('p.portfolio_id = ?::uuid');
    expect(textOf(rawSql)).toContain('p.manager_id = ANY(?::uuid[])');
    expect(textOf(rawSql)).toContain('LEFT JOIN project_pins pin ON pin.project_id = p.id');
    expect(textOf(rawSql)).toContain(
      'ORDER BY (pin.pinned_at IS NOT NULL) DESC, pin.pinned_at DESC NULLS LAST, p.updated_at DESC, p.id DESC',
    );
    expect(textOf(rawSql)).toContain('LIMIT ?::int');
    expect(findMany).toHaveBeenCalledTimes(1);
    // Правило archived=true в filterTree автоматически снимает базовый archived=exclude (I2).
    queryRaw.mockClear();
    await service.list(USER, {
      scope: 'mine',
      archived: 'exclude',
      limit: 20,
      filterTree: {
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'archived', op: 'eq', value: true }],
      },
    });
    const archivedSql = textOf(queryRaw.mock.calls[0]![0] as Prisma.Sql);
    expect(archivedSql).not.toContain('p.archived_at IS NULL');
    expect(archivedSql).toContain('p.archived_at IS NOT NULL');
  });

  it('отклоняет невалидный UUID в stage/participant (422) и батчит expandStageIdsBySource', async () => {
    const expand = vi.fn().mockResolvedValue([STAGE1, STAGE1_COPY]);
    for (const field of ['stage', 'participant'] as const) {
      await expect(
        buildProjectTreeWhereSql(
          USER,
          {
            filterTree: {
              kind: 'group',
              logic: 'and',
              items: [{ kind: 'rule', field, op: 'eq', value: 'bad-uuid' }],
            },
          },
          { workflowBridge: { expandStageIdsBySource: expand } as never },
        ),
      ).rejects.toMatchObject({ code: ErrorCode.LIST_FIELD_INVALID, httpStatus: 422 });
    }
    expect(expand).not.toHaveBeenCalled();

    const { sql, hasArchivedRule } = await buildProjectTreeWhereSql(
      USER,
      {
        filterTree: {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'stage', op: 'in', value: [STAGE1, STAGE1_COPY] }],
        },
      },
      { workflowBridge: { expandStageIdsBySource: expand } as never },
    );
    expect(expand).toHaveBeenCalledTimes(1);
    expect(hasArchivedRule).toBe(false);
    expect(sql?.values).toContainEqual([STAGE1, STAGE1_COPY]);
  });
});
