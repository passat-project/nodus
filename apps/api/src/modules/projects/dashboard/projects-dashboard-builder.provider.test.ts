import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser, type WidgetQueryBody } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { PrismaService } from '../../../core/database/prisma.service.js';
import {
  buildProjectsRbacSql,
  describeProjectsSchemas,
  executeFoldersIssuedRatio,
  executeProjectsBuilder,
  executeProjectsDrilldown,
} from './projects-dashboard-builder.provider.js';

const P_SECRET = '00000000-0000-4000-8000-000000000101';
const PORTFOLIO_ID = '00000000-0000-4000-8000-000000000102';
const CF_ID = '00000000-0000-4000-8000-000000000103';
const KIND_ID = '00000000-0000-4000-8000-000000000104';
const IND_ID = '00000000-0000-4000-8000-000000000105';

const REGULAR_USER: AuthUser = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'emp@nodus.local',
  displayName: 'Инженер',
  permissions: [],
};

const SECRET_VIEWER: AuthUser = {
  id: '00000000-0000-4000-8000-000000000002',
  email: 'dir@nodus.local',
  displayName: 'Директор',
  permissions: [Permission.PROJECT_VIEW_SECRET],
};

/** Разворачивает аргументы `$queryRaw` в плоскую пару `{ sql, values }`. */
function captureRaw(first: unknown, ...rest: unknown[]) {
  const q = Array.isArray(first)
    ? Prisma.sql(first as unknown as TemplateStringsArray, ...rest)
    : (first as Prisma.Sql);
  return { sql: q.sql, values: [...q.values] };
}

/** Мок Prisma для проектов/папок с перехватом `$queryRaw` и метаданных видов папок. */
function makePrismaSpy(options?: { rawRows?: unknown[]; txRows?: unknown[] }) {
  const rawQueries: { sql: string; values: unknown[] }[] = [];
  const txQueries: { sql: string; values: unknown[] }[] = [];
  const tx = {
    $executeRawUnsafe: vi.fn().mockResolvedValue(0),
    $queryRaw: vi.fn().mockImplementation((first: unknown, ...rest: unknown[]) => {
      txQueries.push(captureRaw(first, ...rest));
      return Promise.resolve(options?.txRows ?? [{ val: 2, currencies: 0 }]);
    }),
  };
  const prisma = {
    project: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    fieldDefinition: {
      findMany: vi.fn().mockResolvedValue([{ id: CF_ID, name: 'Договор', type: 'text' }]),
    },
    nodeKind: {
      findMany: vi.fn().mockResolvedValue([
        {
          id: KIND_ID,
          name: 'Том',
          config: {
            indicators: [
              {
                id: IND_ID,
                name: 'Готовность',
                kind: 'summary',
                source: { kind: 'folder_tasks' },
                aggregate: { fn: 'count' },
              },
            ],
          },
        },
      ]),
    },
    $queryRaw: vi.fn().mockImplementation((first: unknown, ...rest: unknown[]) => {
      rawQueries.push(captureRaw(first, ...rest));
      return Promise.resolve(options?.rawRows ?? [{ total: 4, issued: 3 }]);
    }),
    $transaction: vi.fn().mockImplementation((fn: (t: typeof tx) => unknown) => fn(tx)),
  } as unknown as PrismaService;
  return { prisma, rawQueries, txQueries };
}

/** Юнит-тесты BI-конструктора, RLS и схем модуля `projects` (#1466). */
describe('ProjectsDashboardBuilder (#1466)', () => {
  it('buildProjectsRbacSql изолирует секретные проекты от обычного пользователя и учитывает scope project/portfolio', () => {
    const regNoPart = buildProjectsRbacSql(REGULAR_USER, []);
    expect(regNoPart.map((p) => p.sql).join(' ')).toBe(`p."visibility" = 'open'`);

    const regWithPart = buildProjectsRbacSql(REGULAR_USER, [P_SECRET], {
      kind: 'project',
      projectId: P_SECRET,
    });
    expect(regWithPart[0]?.sql).toContain(`p."id" = ANY`);
    expect(regWithPart[1]?.sql).toContain(`p."id" =`);
    expect(regWithPart[1]?.values).toContain(P_SECRET);

    const secretScope = buildProjectsRbacSql(SECRET_VIEWER, [], {
      kind: 'portfolio',
      portfolioId: PORTFOLIO_ID,
    });
    expect(secretScope.map((p) => p.sql).join(' ')).not.toContain(`p."visibility" = 'open'`);
    expect(secretScope[0]?.sql).toContain(`p."portfolio_id" =`);
    expect(secretScope[0]?.values).toContain(PORTFOLIO_ID);
  });

  it('executeFoldersIssuedRatio фильтрует конфиденциальные задачи по t."confidential" = false и actorId', async () => {
    const { prisma, txQueries } = makePrismaSpy({ txRows: [{ total: 4, issued: 3 }] });
    const rbac = buildProjectsRbacSql(REGULAR_USER, []);
    const res = await executeFoldersIssuedRatio(prisma, rbac, REGULAR_USER, '2026-12-12T00:00:00Z');

    expect(res.status).toBe('ok');
    expect(res.data).toMatchObject({ kind: 'kpi', value: 75, unit: '%', hint: 'Выдано 3 из 4' });
    expect(txQueries[0]?.sql).toContain(`t."confidential" = false`);
    expect(txQueries[0]?.values).toContain(REGULAR_USER.id);
  });

  it('executeProjectsBuilder поддерживает projects и folders с разным RBAC для 2 пользователей', async () => {
    const { prisma, txQueries } = makePrismaSpy();
    const projectQuery: WidgetQueryBody = {
      kind: 'kpi',
      source: 'projects',
      metric: 'projects_active',
      period: 'all',
      builderQuery: {
        entity: 'projects',
        measures: [{ fn: 'count' }],
        where: [],
        sortBy: 'value_desc',
        limit: 10,
      },
    };
    await executeProjectsBuilder(prisma, projectQuery, REGULAR_USER, []);
    expect(txQueries[0]?.sql).toContain(`"projects" p`);
    expect(txQueries[0]?.sql).toContain(`p."visibility" = 'open'`);

    txQueries.length = 0;
    const folderQuery: WidgetQueryBody = {
      kind: 'kpi',
      source: 'projects',
      metric: 'projects_active',
      period: 'all',
      builderQuery: {
        entity: 'folders',
        measures: [{ fn: 'count' }],
        where: [],
        sortBy: 'value_desc',
        limit: 10,
      },
    };
    await executeProjectsBuilder(prisma, folderQuery, SECRET_VIEWER, []);
    expect(txQueries[0]?.sql).toContain(`"project_nodes" n`);
    expect(txQueries[0]?.sql).not.toContain(`p."visibility" = 'open'`);
  });

  it('executeProjectsDrilldown фильтрует по projectStatus / projectTypeId / portfolioId и поддерживает folders', async () => {
    const { prisma, txQueries } = makePrismaSpy({ txRows: [{ cnt: 1 }] });
    const base = {
      kind: 'kpi' as const,
      source: 'projects' as const,
      metric: 'projects_active' as const,
      period: 'all' as const,
    };
    await executeProjectsDrilldown(
      prisma,
      { query: base, dimension: 'projectStatus', bucketKey: 'active', limit: 20 },
      REGULAR_USER,
      [],
    );
    expect(txQueries[0]?.sql).toContain('p."status" =');

    txQueries.length = 0;
    await executeProjectsDrilldown(
      prisma,
      {
        query: {
          ...base,
          builderQuery: {
            entity: 'folders',
            measures: [{ fn: 'count' }],
            where: [],
            sortBy: 'value_desc',
            limit: 10,
          },
        },
        dimension: 'portfolioId',
        bucketKey: PORTFOLIO_ID,
        limit: 20,
      },
      SECRET_VIEWER,
      [],
    );
    expect(txQueries[0]?.sql).toContain(`"project_nodes" n`);
    expect(txQueries[0]?.sql).toContain('p."portfolio_id"::text =');
  });

  it('describeProjectsSchemas возвращает projects и folders с ind.<id> (по правам hydrator) и ancestor.<kindId>', async () => {
    const { prisma } = makePrismaSpy();
    // Без actor/hydrator показатели скрываются fail-closed (I8).
    const hiddenSchemas = await describeProjectsSchemas(prisma);
    expect(hiddenSchemas[1]?.fields.map((f) => f.key)).not.toContain(`ind.${IND_ID}`);

    const hydrator = { hiddenIndicatorIds: vi.fn().mockResolvedValue(new Set<string>()) };
    const schemas = await describeProjectsSchemas(prisma, REGULAR_USER, hydrator as never);
    expect(schemas.map((s) => s.entity)).toEqual(['projects', 'folders']);

    const projectKeys = schemas[0]?.fields.map((f) => f.key) ?? [];
    expect(projectKeys).toContain(`cf.${CF_ID}`);

    const folderKeys = schemas[1]?.fields.map((f) => f.key) ?? [];
    expect(folderKeys).toContain(`ind.${IND_ID}`);
    expect(folderKeys).toContain(`ancestor.${KIND_ID}`);
    expect(folderKeys).toContain(`cf.${CF_ID}`);
  });

  it('проверяет fail-closed портфеля и каталога процессов, resultIssued, bounds, no-type/no-portfolio и drilldownIdExpr', async () => {
    // Портфельный скоуп без portfolioId закрывается безопасным false.
    const emptyPortfolioScope = buildProjectsRbacSql(SECRET_VIEWER, [], {
      kind: 'portfolio',
      portfolioId: '',
    });
    expect(emptyPortfolioScope.map((p) => p.sql)).toContain('false');

    // Без каталога процессов ветка задач закрыта (`AND false`), при этом учитывается resultIssued у разрешённых показателей;
    // с каталогом процессов исключаются непубличные типы задач.
    const { prisma, txQueries } = makePrismaSpy({ txRows: [{ total: 2, issued: 1 }] });
    const hydrator = { hiddenIndicatorIds: vi.fn().mockResolvedValue(new Set<string>()) };
    const rbac = buildProjectsRbacSql(REGULAR_USER, []);
    await executeFoldersIssuedRatio(
      prisma,
      rbac,
      REGULAR_USER,
      '2026-12-12T00:00:00Z',
      hydrator as never,
    );
    expect(txQueries[0]?.sql).toContain(`(kv.value ->> 'resultIssued')::boolean = true`);
    expect(txQueries[0]?.sql).toContain('AND false');

    txQueries.length = 0;
    const processCatalog = {
      nonPublicTaskTypeIds: vi.fn().mockResolvedValue(['00000000-0000-4000-8000-000000000201']),
    };
    await executeFoldersIssuedRatio(
      prisma,
      rbac,
      REGULAR_USER,
      '2026-12-12T00:00:00Z',
      hydrator as never,
      processCatalog as never,
    );
    expect(txQueries[0]?.sql).toContain('NOT (t."type_id" = ANY(');

    // Период (7d) применяет bounds, значения 'no-type'/'no-portfolio' дают IS NULL, а drilldownIdExpr равен n."project_id".
    txQueries.length = 0;
    await executeProjectsBuilder(
      prisma,
      {
        kind: 'kpi',
        source: 'projects',
        metric: 'projects_active',
        period: '7d',
        builderQuery: {
          entity: 'projects',
          measures: [{ fn: 'count' }],
          where: [],
          sortBy: 'value_desc',
          limit: 10,
        },
      },
      SECRET_VIEWER,
      [],
    );
    expect(txQueries[0]?.sql).toContain('p."created_at" >=');

    txQueries.length = 0;
    await executeProjectsDrilldown(
      prisma,
      {
        query: { kind: 'kpi', source: 'projects', metric: 'projects_active', period: '7d' },
        dimension: 'projectTypeId',
        bucketKey: 'no-type',
        limit: 10,
      },
      SECRET_VIEWER,
      [],
    );
    expect(txQueries[0]?.sql).toContain('p."type_id" IS NULL');
    expect(txQueries[0]?.sql).toContain('p."created_at" >=');

    txQueries.length = 0;
    await executeProjectsDrilldown(
      prisma,
      {
        query: {
          kind: 'kpi',
          source: 'projects',
          metric: 'projects_active',
          period: 'all',
          builderQuery: {
            entity: 'folders',
            measures: [{ fn: 'count' }],
            where: [],
            sortBy: 'value_desc',
            limit: 10,
          },
        },
        dimension: 'portfolioId',
        bucketKey: 'no-portfolio',
        limit: 10,
      },
      SECRET_VIEWER,
      [],
    );
    expect(txQueries[0]?.sql).toContain('p."portfolio_id" IS NULL');
    expect(txQueries[0]?.sql).toContain('DISTINCT ON (n."project_id")');
  });
});
