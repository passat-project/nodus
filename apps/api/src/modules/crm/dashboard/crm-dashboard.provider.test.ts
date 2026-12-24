import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser, type WidgetQueryBody } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { PrismaService } from '../../../core/database/prisma.service.js';
import type { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import type { LetterVisibilityReader } from '../../correspondence/ports/letter-visibility.port.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import { CrmDashboardProvider } from './crm-dashboard.provider.js';

const CP_1 = '00000000-0000-4000-8000-000000000501';
const L_OPEN = '00000000-0000-4000-8000-000000000502';
const L_CONF = '00000000-0000-4000-8000-000000000503';
const P_OPEN = '00000000-0000-4000-8000-000000000504';
const P_SECRET = '00000000-0000-4000-8000-000000000505';

const USER_A: AuthUser = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'a@nodus.local',
  displayName: 'Сотрудник А',
  permissions: [],
};

const USER_B: AuthUser = {
  id: '00000000-0000-4000-8000-000000000002',
  email: 'b@nodus.local',
  displayName: 'Руководитель Б',
  permissions: [Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL, Permission.PROJECT_VIEW_SECRET],
};

/** Разворачивает аргументы `$queryRaw` в плоскую пару `{ sql, values }`. */
function captureRaw(first: unknown, ...rest: unknown[]) {
  const q = Array.isArray(first)
    ? Prisma.sql(first as unknown as TemplateStringsArray, ...rest)
    : (first as Prisma.Sql);
  return { sql: q.sql, values: [...q.values] };
}

/** Мок провайдера CRM с перехватом `$queryRaw`/`$transaction` и разными правами видимости. */
function makeProvider(options?: { enabled?: boolean; usages?: unknown[]; txRows?: unknown[] }) {
  const txQueries: { sql: string; values: unknown[] }[] = [];
  const tx = {
    $executeRawUnsafe: vi.fn().mockResolvedValue(0),
    $queryRaw: vi.fn().mockImplementation((first: unknown, ...rest: unknown[]) => {
      txQueries.push(captureRaw(first, ...rest));
      return Promise.resolve(options?.usages ?? options?.txRows ?? [{ val: 2, currencies: 0 }]);
    }),
  };
  const prisma = {
    $queryRaw: vi.fn().mockResolvedValue(options?.usages ?? []),
    $transaction: vi.fn().mockImplementation((fn: (t: typeof tx) => unknown) => fn(tx)),
  } as unknown as PrismaService;
  const flags = {
    isEnabled: vi.fn().mockResolvedValue(options?.enabled ?? true),
  } as unknown as FeatureFlagService;
  const letters = {
    visibleLetterIds: vi
      .fn()
      .mockImplementation(async (ids: readonly string[], actor: AuthUser) =>
        actor.id === USER_B.id ? new Set(ids) : new Set([L_OPEN]),
      ),
  } as unknown as LetterVisibilityReader;
  const projects = {
    viewScopeFor: vi
      .fn()
      .mockImplementation(async (actor: { id: string }) =>
        actor.id === USER_B.id
          ? { visibleProjectIds: [P_OPEN, P_SECRET], hiddenProjectIds: [] }
          : { visibleProjectIds: [P_OPEN], hiddenProjectIds: [P_SECRET] },
      ),
  } as unknown as ProjectReader;

  return {
    provider: new CrmDashboardProvider(prisma, flags, letters, projects),
    txQueries,
  };
}

/** Юнит-тесты BI-провайдера модуля `crm` (#1466, SEC-20, I8). */
describe('CrmDashboardProvider (#1466)', () => {
  it('возвращает module_disabled и пустые drillDown/schema при выключенном флаге crm', async () => {
    const { provider } = makeProvider({ enabled: false });
    const q: WidgetQueryBody = {
      kind: 'chart',
      source: 'crm',
      metric: 'crm_top_counterparties',
      period: 'all',
    };
    expect((await provider.execute(q, USER_A)).status).toBe('module_disabled');
    expect((await provider.executeBuilderQuery(q)).status).toBe('module_disabled');
    expect(await provider.drillDown({ query: q, limit: 10 })).toEqual({
      title: 'Контрагенты',
      items: [],
      total: 0,
    });
    expect(await provider.describeSchema()).toEqual([]);
  });

  it('исключает скрытое письмо и секретный проект у пользователя А и показывает у пользователя Б (chart + leaderboard)', async () => {
    const usages = [
      { cp_id: CP_1, cp_name: 'ООО СтройПроект', source_kind: 'letter', source_id: L_OPEN },
      { cp_id: CP_1, cp_name: 'ООО СтройПроект', source_kind: 'letter', source_id: L_CONF },
      { cp_id: CP_1, cp_name: 'ООО СтройПроект', source_kind: 'project', source_id: P_OPEN },
      { cp_id: CP_1, cp_name: 'ООО СтройПроект', source_kind: 'project', source_id: P_SECRET },
    ];
    const { provider } = makeProvider({ usages });

    const chartA = await provider.execute(
      { kind: 'chart', source: 'crm', metric: 'crm_top_counterparties', period: 'all' },
      USER_A,
    );
    const lbB = await provider.execute(
      {
        kind: 'leaderboard',
        source: 'crm',
        metric: 'crm_top_counterparties',
        limit: 5,
        period: 'all',
      },
      USER_B,
    );

    expect(chartA.status).toBe('ok');
    expect(chartA.data).toMatchObject({
      kind: 'chart',
      total: 2,
      points: [{ key: CP_1, label: 'ООО СтройПроект', value: 2 }],
    });
    expect(lbB.status).toBe('ok');
    expect(lbB.data).toMatchObject({
      kind: 'leaderboard',
      rows: [{ id: CP_1, label: 'ООО СтройПроект', value: 4, linkTo: `/crm/${CP_1}` }],
    });
  });

  it('поддерживает executeBuilderQuery, drillDown и describeSchema для counterparties', async () => {
    const { provider, txQueries } = makeProvider({ txRows: [{ cnt: 1 }] });
    const query: WidgetQueryBody = {
      kind: 'kpi',
      source: 'crm',
      metric: 'crm_top_counterparties',
      period: 'all',
      builderQuery: {
        entity: 'counterparties',
        measures: [{ fn: 'count' }],
        where: [],
        sortBy: 'value_desc',
        limit: 10,
      },
    };

    await provider.execute(query, USER_A);
    expect(txQueries[0]?.sql).toContain('FROM "counterparties" cp');
    expect(txQueries[0]?.sql).toContain('cp."archived_at" IS NULL');

    txQueries.length = 0;
    await provider.drillDown({ query, limit: 15 });
    expect(txQueries).toHaveLength(1);
    expect(txQueries[0]?.sql).toContain('COUNT(*) OVER()');
    expect(txQueries[0]?.sql).toContain('cp."archived_at" IS NULL');

    const schema = await provider.describeSchema();
    expect(schema[0]?.entity).toBe('counterparties');
    expect(schema[0]?.fields.map((f) => f.key)).toEqual([
      'shortName',
      'fullName',
      'unp',
      'createdAt',
    ]);
  });

  it('учитывает фичефлаги correspondence/projects (allowlist), игнорирует неизвестные source_kind и применяет период (I10)', async () => {
    const usages = [
      { cp_id: CP_1, cp_name: 'ООО СтройПроект', source_kind: 'letter', source_id: L_OPEN },
      { cp_id: CP_1, cp_name: 'ООО СтройПроект', source_kind: 'project', source_id: P_OPEN },
      { cp_id: CP_1, cp_name: 'ООО СтройПроект', source_kind: 'unknown_future', source_id: 'x' },
    ];
    const txQueries: { sql: string; values: unknown[] }[] = [];
    const tx = {
      $executeRawUnsafe: vi.fn().mockResolvedValue(0),
      $queryRaw: vi.fn().mockImplementation((first: unknown, ...rest: unknown[]) => {
        txQueries.push(captureRaw(first, ...rest));
        return Promise.resolve(usages);
      }),
    };
    const prisma = {
      $transaction: vi.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    } as unknown as PrismaService;
    const flags = {
      isEnabled: vi.fn(async (key: string) => key === 'crm'),
    } as unknown as FeatureFlagService;
    const letters = { visibleLetterIds: vi.fn() } as unknown as LetterVisibilityReader;
    const projects = {
      freshViewScopeFor: vi.fn().mockResolvedValue({ visibleProjectIds: [], hiddenProjectIds: [] }),
      viewScopeFor: vi.fn(),
    } as unknown as ProjectReader;

    const provider = new CrmDashboardProvider(prisma, flags, letters, projects);
    const res = await provider.execute(
      { kind: 'chart', source: 'crm', metric: 'crm_top_counterparties', period: 'all' },
      USER_A,
    );
    expect(res.status).toBe('empty');
    expect(letters.visibleLetterIds).not.toHaveBeenCalled();
    expect(projects.freshViewScopeFor).toHaveBeenCalledTimes(1);

    // executeBuilderQuery с period: '30d' добавляет фильтр по cp."created_at".
    txQueries.length = 0;
    tx.$queryRaw.mockImplementationOnce((first: unknown, ...rest: unknown[]) => {
      txQueries.push(captureRaw(first, ...rest));
      return Promise.resolve([{ val: 1, currencies: 0 }]);
    });
    await provider.executeBuilderQuery({
      kind: 'kpi',
      source: 'crm',
      metric: 'crm_top_counterparties',
      period: '30d',
      builderQuery: {
        entity: 'counterparties',
        measures: [{ fn: 'count' }],
        where: [],
        sortBy: 'value_desc',
        limit: 10,
      },
    });
    expect(txQueries[0]?.sql).toContain('cp."created_at" >=');
  });
});
