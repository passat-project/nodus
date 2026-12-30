import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { PrismaService } from '../../../core/database/prisma.service.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  buildLettersRbacSql,
  computeLettersByDirection,
  computeLettersTrend,
  describeLettersSchemas,
  executeLetterExtendedMetric,
  executeLettersBuilder,
  executeLettersDrilldown,
  resolveLetterScopeProjectIds,
} from './correspondence-dashboard-builder.provider.js';

const P1 = '00000000-0000-4000-8000-000000000201';
const PORTFOLIO_1 = '00000000-0000-4000-8000-000000000202';
const CF_ID = '00000000-0000-4000-8000-000000000203';

const REGULAR_USER: AuthUser = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'sec@nodus.local',
  displayName: 'Сотрудник',
  permissions: [],
};

const CONF_VIEWER: AuthUser = {
  id: '00000000-0000-4000-8000-000000000002',
  email: 'chief@nodus.local',
  displayName: 'Канцелярия',
  permissions: [Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL],
};

/** Разворачивает аргументы `$queryRaw` в плоскую пару `{ sql, values }`. */
function captureRaw(first: unknown, ...rest: unknown[]) {
  const q = Array.isArray(first)
    ? Prisma.sql(first as unknown as TemplateStringsArray, ...rest)
    : (first as Prisma.Sql);
  return { sql: q.sql, values: [...q.values] };
}

/** Мок Prisma для писем с поддержкой `$queryRaw`, `$transaction`, `letter.findMany`/`groupBy`. */
function makePrismaSpy(options?: {
  rawRows?: unknown[];
  txRows?: unknown[];
  trendRows?: { registeredAt: Date | null }[];
  dirRows?: { direction: string; _count: { _all: number } }[];
}) {
  const rawQueries: { sql: string; values: unknown[] }[] = [];
  const txQueries: { sql: string; values: unknown[] }[] = [];
  const tx = {
    $executeRawUnsafe: vi.fn().mockResolvedValue(0),
    $queryRaw: vi.fn().mockImplementation((first: unknown, ...rest: unknown[]) => {
      txQueries.push(captureRaw(first, ...rest));
      return Promise.resolve(options?.txRows ?? [{ val: 5, currencies: 0 }]);
    }),
  };
  const prisma = {
    fieldDefinition: {
      findMany: vi.fn().mockResolvedValue([{ id: CF_ID, name: 'Индекс дела', type: 'text' }]),
    },
    letter: {
      findMany: vi.fn().mockResolvedValue(options?.trendRows ?? []),
      groupBy: vi.fn().mockResolvedValue(options?.dirRows ?? []),
    },
    $queryRaw: vi.fn().mockImplementation((first: unknown, ...rest: unknown[]) => {
      rawQueries.push(captureRaw(first, ...rest));
      return Promise.resolve(options?.rawRows ?? []);
    }),
    $transaction: vi.fn().mockImplementation((fn: (t: typeof tx) => unknown) => fn(tx)),
  } as unknown as PrismaService;
  return { prisma, rawQueries, txQueries };
}

/** Юнит-тесты BI-конструктора и расширенных метрик модуля `correspondence` (#1466). */
describe('CorrespondenceDashboardBuilder (#1466)', () => {
  it('resolveLetterScopeProjectIds работает fail-closed без projectReader для project/portfolio', async () => {
    expect(await resolveLetterScopeProjectIds(undefined, REGULAR_USER)).toBeNull();
    expect(await resolveLetterScopeProjectIds({ kind: 'company' }, REGULAR_USER)).toBeNull();
    expect(
      await resolveLetterScopeProjectIds({ kind: 'project', projectId: P1 }, REGULAR_USER),
    ).toEqual([]);
    expect(
      await resolveLetterScopeProjectIds(
        { kind: 'portfolio', portfolioId: PORTFOLIO_1 },
        REGULAR_USER,
      ),
    ).toEqual([]);

    const reader = {
      refsFor: vi.fn().mockResolvedValue([{ id: P1, name: 'Проект' }]),
      visibleProjectIdsInPortfolio: vi.fn().mockResolvedValue([P1]),
    } as unknown as ProjectReader;
    expect(
      await resolveLetterScopeProjectIds({ kind: 'project', projectId: P1 }, REGULAR_USER, reader),
    ).toEqual([P1]);
    expect(
      await resolveLetterScopeProjectIds(
        { kind: 'portfolio', portfolioId: PORTFOLIO_1 },
        REGULAR_USER,
        reader,
      ),
    ).toEqual([P1]);
  });

  it('buildLettersRbacSql различает обычного сотрудника и CORRESPONDENCE_VIEW_CONFIDENTIAL', () => {
    const reg = buildLettersRbacSql(REGULAR_USER, []);
    const regSql = reg.map((p) => p.sql).join(' ');
    expect(regSql).toContain('l."confidential" = false');
    expect(regSql).toContain('letter_participants');
    expect(regSql).toContain('false');

    const conf = buildLettersRbacSql(CONF_VIEWER, [P1]);
    const confSql = conf.map((p) => p.sql).join(' ');
    expect(confSql).not.toContain('l."confidential" = false');
    expect(confSql).toContain('l."project_id" = ANY');
  });

  it('executeLetterExtendedMetric считает letters_assignments_completion и letters_spent_hours по колонкам проекции под BI-таймаутом', async () => {
    const rbac = buildLettersRbacSql(REGULAR_USER, null);
    const compSpy = makePrismaSpy({ txRows: [{ total: 8, closed: 6 }] });
    const comp = await executeLetterExtendedMetric(
      compSpy.prisma,
      'letters_assignments_completion',
      rbac,
      new Date('2026-12-01T00:00:00Z'),
      new Date('2026-12-12T00:00:00Z'),
      '2026-12-12T00:00:00Z',
    );
    expect(comp?.data).toMatchObject({
      kind: 'kpi',
      value: 75,
      unit: '%',
      hint: 'Выполнено 6 из 8',
    });
    expect(compSpy.txQueries[0]?.sql).toContain('l."assignments_total"');

    const hoursSpy = makePrismaSpy({ txRows: [{ minutes: 150 }] });
    const hours = await executeLetterExtendedMetric(
      hoursSpy.prisma,
      'letters_spent_hours',
      rbac,
      null,
      new Date('2026-12-12T00:00:00Z'),
      '2026-12-12T00:00:00Z',
    );
    expect(hours?.data).toMatchObject({
      kind: 'kpi',
      value: 150,
      valueFormat: 'duration_minutes',
    });
    expect(hoursSpy.txQueries[0]?.sql).toContain('l."assignments_spent_minutes"');

    expect(
      await executeLetterExtendedMetric(
        hoursSpy.prisma,
        'unknown_metric',
        rbac,
        null,
        new Date(),
        '',
      ),
    ).toBeNull();
  });

  it('executeLettersBuilder и executeLettersDrilldown применяют RLS и letterDirection', async () => {
    const { prisma, txQueries } = makePrismaSpy({ txRows: [{ val: 2, currencies: 0 }] });
    const query = {
      kind: 'kpi' as const,
      source: 'correspondence' as const,
      metric: 'letters_incoming' as const,
      period: '30d' as const,
      scopeContext: { kind: 'project' as const, projectId: P1 },
      builderQuery: {
        entity: 'letters' as const,
        measures: [{ fn: 'count' as const }],
        where: [],
        sortBy: 'value_desc' as const,
        limit: 10,
      },
    };
    // Без projectReader scopeContext: project даёт fail-closed false.
    await executeLettersBuilder(prisma, query, REGULAR_USER);
    expect(txQueries[0]?.sql).toContain('l."confidential" = false');
    expect(txQueries[0]?.sql).toContain('false');

    // scopeContext: personal в личном отчёте не режет письма fail-closed (действует обычный RBAC, #1843).
    txQueries.length = 0;
    await executeLettersBuilder(
      prisma,
      { ...query, scopeContext: { kind: 'personal' as const } },
      REGULAR_USER,
    );
    expect(txQueries[0]?.sql).toContain('l."confidential" = false');
    expect(txQueries[0]?.sql).not.toContain('AND (false)');

    txQueries.length = 0;
    await executeLettersDrilldown(
      prisma,
      {
        query: { ...query, scopeContext: undefined },
        dimension: 'letterDirection',
        bucketKey: 'incoming',
        limit: 20,
      },
      CONF_VIEWER,
    );
    expect(txQueries[0]?.sql).not.toContain('l."confidential" = false');
    expect(txQueries[0]?.sql).toContain('l."direction" =');
    expect(txQueries[0]?.values).toContain('incoming');
  });

  it('describeLettersSchemas, computeLettersTrend и computeLettersByDirection работают с данными и пустыми результатами', async () => {
    const { prisma } = makePrismaSpy({
      trendRows: [
        { registeredAt: new Date('2026-12-01T10:00:00Z') },
        { registeredAt: new Date('2026-12-02T10:00:00Z') },
      ],
      dirRows: [
        { direction: 'incoming', _count: { _all: 3 } },
        { direction: 'outgoing', _count: { _all: 1 } },
      ],
    });
    const schemas = await describeLettersSchemas(prisma);
    expect(schemas[0]?.entity).toBe('letters');
    expect(schemas[0]?.fields.map((f) => f.key)).toContain(`cf.${CF_ID}`);

    const trend = await computeLettersTrend(prisma, {}, null, new Date(), '2026-12-12T00:00:00Z');
    expect(trend.status).toBe('ok');
    expect(trend.data).toMatchObject({ kind: 'chart', total: 2 });

    const byDir = await computeLettersByDirection(
      prisma,
      {},
      null,
      new Date(),
      '2026-12-12T00:00:00Z',
    );
    expect(byDir.status).toBe('ok');
    expect(byDir.data).toMatchObject({
      kind: 'chart',
      total: 4,
      points: [
        { key: 'incoming', label: 'Входящие', value: 3 },
        { key: 'outgoing', label: 'Исходящие', value: 1 },
      ],
    });

    const emptySpy = makePrismaSpy();
    expect((await computeLettersTrend(emptySpy.prisma, {}, null, new Date(), '')).status).toBe(
      'empty',
    );
    expect(
      (await computeLettersByDirection(emptySpy.prisma, {}, null, new Date(), '')).status,
    ).toBe('empty');
  });

  it('loadLetterCfDefs передаёт settings.multiple в BiCfDef и разворачивает LEFT JOIN LATERAL (#1897)', async () => {
    const spy = makePrismaSpy({ txRows: [{ g_key: P1, g_label: 'Проект 1', m_0: 3 }] });
    const multiDef = { id: CF_ID, name: 'Проекты', type: 'project', settings: { multiple: true } };
    const customFields = { definitions: vi.fn().mockResolvedValue([multiDef]) };
    const projectReader = {
      viewScopeFor: vi.fn().mockResolvedValue({ hiddenProjectIds: [] }),
    } as unknown as ProjectReader;

    await executeLettersBuilder(
      spy.prisma,
      {
        kind: 'chart',
        source: 'correspondence',
        metric: 'letters_by_direction',
        period: 'all',
        builderQuery: {
          entity: 'letters',
          groupBy: { field: `cf.${CF_ID}` },
          measures: [{ fn: 'count' }],
          where: [],
          sortBy: 'value_desc',
          limit: 10,
        },
      },
      REGULAR_USER,
      projectReader,
      customFields as never,
    );
    expect(spy.txQueries[0]?.sql).toContain('LEFT JOIN LATERAL');
  });
});
