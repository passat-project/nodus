import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser, type WidgetQueryBody } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { PrismaService } from '../../../core/database/prisma.service.js';
import type { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { RegistriesService } from '../registries.service.js';
import type { RegistryAccessService } from '../registry-access.service.js';
import { RegistriesDashboardProvider } from './registries-dashboard.provider.js';

const REG_A = '00000000-0000-4000-8000-000000000301';
const REG_OTHER = '00000000-0000-4000-8000-000000000302';
const P_HID = '00000000-0000-4000-8000-000000000303';
const T_HID = '00000000-0000-4000-8000-000000000304';
const L_HID = '00000000-0000-4000-8000-000000000305';
const N_HID = '00000000-0000-4000-8000-000000000306';
const P_SCOPE = '00000000-0000-4000-8000-000000000307';
const CF_ID = '00000000-0000-4000-8000-000000000308';
const CF_ID_B = '00000000-0000-4000-8000-000000000309';

const NO_ACCESS_USER: AuthUser = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'guest@nodus.local',
  displayName: 'Без реестров',
  permissions: [],
};

const REG_USER: AuthUser = {
  id: '00000000-0000-4000-8000-000000000002',
  email: 'owner@nodus.local',
  displayName: 'Куратор реестра',
  permissions: [Permission.PROJECT_MANAGE],
};

/** Разворачивает аргументы `$queryRaw` в плоскую пару `{ sql, values }`. */
function captureRaw(first: unknown, ...rest: unknown[]) {
  const q = Array.isArray(first)
    ? Prisma.sql(first as unknown as TemplateStringsArray, ...rest)
    : (first as Prisma.Sql);
  return { sql: q.sql, values: [...q.values] };
}

/** Фабрика провайдера реестров с моками списка реестров, видимости, флагов и Prisma. */
function makeProvider(options?: {
  visibleRegs?: { id: string; name: string }[];
  projectReader?: ProjectReader;
  txRows?: unknown[];
  enabled?: boolean;
  bindings?: {
    targetId: string;
    definition: { id: string; name: string; type: string; settings?: unknown };
  }[];
}) {
  const txQueries: { sql: string; values: unknown[] }[] = [];
  const tx = {
    $executeRawUnsafe: vi.fn().mockResolvedValue(0),
    $queryRaw: vi.fn().mockImplementation((first: unknown, ...rest: unknown[]) => {
      txQueries.push(captureRaw(first, ...rest));
      return Promise.resolve(options?.txRows ?? [{ val: 3, currencies: 0 }]);
    }),
  };
  const defaultBindings = (options?.visibleRegs ?? []).map((reg) => ({
    targetId: reg.id,
    definition: { id: CF_ID, name: 'Статус акта', type: 'text', settings: {} },
  }));
  const prisma = {
    fieldBinding: {
      findMany: vi.fn().mockResolvedValue(options?.bindings ?? defaultBindings),
    },
    $transaction: vi.fn().mockImplementation((fn: (t: typeof tx) => unknown) => fn(tx)),
  } as unknown as PrismaService;
  const registries = {
    list: vi.fn().mockResolvedValue(options?.visibleRegs ?? []),
  } as unknown as RegistriesService;
  const visResult = {
    hiddenProjectIds: [P_HID],
    hiddenTaskIds: [T_HID],
    hiddenLetterIds: [L_HID],
    hiddenNodeIds: [N_HID],
  };
  const access = {
    resolveVisibilityFilter: vi.fn().mockResolvedValue(visResult),
    resolveVisibilityFilterMany: vi.fn().mockResolvedValue(visResult),
  } as unknown as RegistryAccessService;
  const flags = {
    isEnabled: vi.fn().mockResolvedValue(options?.enabled ?? true),
  } as unknown as FeatureFlagService;

  const provider = new RegistriesDashboardProvider(
    prisma,
    registries,
    access,
    options?.projectReader,
    flags,
  );
  return { provider, txQueries, access, flags };
}

/** Юнит-тесты BI-провайдера операционных реестров (#1466, I8). */
describe('RegistriesDashboardProvider (#1466)', () => {
  it('возвращает no_access, пустые drillDown/схемы для пользователя без доступных реестров', async () => {
    const { provider } = makeProvider({ visibleRegs: [] });
    const q: WidgetQueryBody = {
      kind: 'kpi',
      source: 'registries',
      metric: 'tasks_overdue',
      period: '30d',
      builderQuery: {
        entity: 'registry_rows',
        registryId: REG_A,
        measures: [{ fn: 'count' }],
        where: [],
        sortBy: 'value_desc',
        limit: 10,
      },
    };
    expect((await provider.execute(q, NO_ACCESS_USER)).status).toBe('no_access');
    expect(await provider.drillDown({ query: q, limit: 15 }, NO_ACCESS_USER)).toEqual({
      title: 'Строки реестра',
      items: [],
      total: 0,
    });
    expect(await provider.describeSchema(NO_ACCESS_USER)).toEqual([]);
    expect(await provider.describeRegistries(NO_ACCESS_USER)).toEqual([]);
  });

  it('применяет все 4 предиката скрытых сущностей и блокирует чужой bq.registryId', async () => {
    const { provider, txQueries } = makeProvider({
      visibleRegs: [{ id: REG_A, name: 'Реестр ПД' }],
    });
    const ownQuery = {
      kind: 'kpi' as const,
      source: 'registries' as const,
      metric: 'tasks_overdue' as const,
      period: '30d' as const,
      builderQuery: {
        entity: 'registry_rows' as const,
        registryId: REG_A,
        measures: [{ fn: 'count' as const }],
        where: [],
        sortBy: 'value_desc' as const,
        limit: 10,
      },
    };
    const res = await provider.executeBuilderQuery(ownQuery, REG_USER);
    expect(res.status).toBe('ok');
    const sql = txQueries[0]?.sql ?? '';
    const vals = JSON.stringify(txQueries[0]?.values ?? []);
    expect(sql).toContain('rr."project_id" IS NULL OR NOT (rr."project_id" = ANY');
    expect(sql).toContain('rr."task_id" IS NULL OR NOT (rr."task_id" = ANY');
    expect(sql).toContain('rr."letter_id" IS NULL OR NOT (rr."letter_id" = ANY');
    expect(sql).toContain('rr."node_id" IS NULL OR NOT (rr."node_id" = ANY');
    expect(vals).toContain(P_HID);
    expect(vals).toContain(T_HID);
    expect(vals).toContain(L_HID);
    expect(vals).toContain(N_HID);

    // Чужой registryId обязан превратить WHERE в false.
    txQueries.length = 0;
    await provider.executeBuilderQuery(
      { ...ownQuery, builderQuery: { ...ownQuery.builderQuery!, registryId: REG_OTHER } },
      REG_USER,
    );
    expect(txQueries[0]?.sql).toContain('(false)');
  });

  it('scopeContext работает fail-closed без projectReader и фильтрует project_id с projectReader', async () => {
    const noReader = makeProvider({ visibleRegs: [{ id: REG_A, name: 'Реестр' }] });
    const scopedQuery: WidgetQueryBody = {
      kind: 'kpi',
      source: 'registries',
      metric: 'tasks_overdue',
      period: '30d',
      scopeContext: { kind: 'project', projectId: P_SCOPE },
      builderQuery: {
        entity: 'registry_rows',
        measures: [{ fn: 'count' }],
        where: [],
        sortBy: 'value_desc',
        limit: 10,
      },
    };
    await noReader.provider.executeBuilderQuery(scopedQuery, REG_USER);
    expect(noReader.txQueries[0]?.sql).toContain('(false)');

    // scopeContext: personal не режет реестры fail-closed даже без projectReader (#1843).
    noReader.txQueries.length = 0;
    await noReader.provider.executeBuilderQuery(
      { ...scopedQuery, scopeContext: { kind: 'personal' } },
      REG_USER,
    );
    expect(noReader.txQueries[0]?.sql).not.toContain('(false)');

    const projectReader = {
      refsFor: vi.fn().mockResolvedValue([{ id: P_SCOPE, name: 'Проект' }]),
    } as unknown as ProjectReader;
    const withReader = makeProvider({
      visibleRegs: [{ id: REG_A, name: 'Реестр' }],
      projectReader,
    });
    await withReader.provider.executeBuilderQuery(scopedQuery, REG_USER);
    expect(withReader.txQueries[0]?.sql).toContain('rr."project_id" =');
    expect(withReader.txQueries[0]?.values).toContain(P_SCOPE);
  });

  it('поддерживает drillDown, describeSchema и describeRegistries для пользователя с реестром', async () => {
    const { provider, txQueries } = makeProvider({
      visibleRegs: [{ id: REG_A, name: 'Реестр замечаний' }],
      txRows: [{ cnt: 1 }],
    });
    const q: WidgetQueryBody = {
      kind: 'kpi',
      source: 'registries',
      metric: 'tasks_overdue',
      period: '30d',
    };
    await provider.drillDown({ query: q, limit: 10 }, REG_USER);
    expect(txQueries).toHaveLength(1);
    expect(txQueries[0]?.sql).toContain('COUNT(*) OVER()');
    expect(txQueries[0]?.sql).toContain('rr."registry_id" = ANY');

    const schema = await provider.describeSchema(REG_USER);
    expect(schema[0]?.entity).toBe('registry_rows');
    expect(schema[0]?.fields.map((f) => f.key)).toContain(`cf.${CF_ID}`);

    const regs = await provider.describeRegistries(REG_USER);
    expect(regs).toHaveLength(1);
    expect(regs[0]?.id).toBe(REG_A);
    expect(regs[0]?.name).toBe('Реестр замечаний');
  });

  it('возвращает module_disabled и пустые схемы при выключенном фичефлаге registries (I10)', async () => {
    const { provider } = makeProvider({
      visibleRegs: [{ id: REG_A, name: 'Реестр ПД' }],
      enabled: false,
    });
    const q: WidgetQueryBody = {
      kind: 'kpi',
      source: 'registries',
      metric: 'tasks_overdue',
      period: '30d',
      builderQuery: {
        entity: 'registry_rows',
        registryId: REG_A,
        measures: [{ fn: 'count' }],
        where: [],
        sortBy: 'value_desc',
        limit: 10,
      },
    };
    expect(await provider.isAvailable()).toBe(false);
    expect((await provider.execute(q, REG_USER)).status).toBe('module_disabled');
    expect(await provider.drillDown({ query: q, limit: 10 }, REG_USER)).toEqual({
      title: 'Строки реестра',
      items: [],
      total: 0,
    });
    expect(await provider.describeSchema(REG_USER)).toEqual([]);
    expect(await provider.describeRegistries(REG_USER)).toEqual([]);
  });

  it('при >20 видимых реестрах использует один батчевый resolveVisibilityFilterMany и передаёт все реестры', async () => {
    const manyRegs = Array.from({ length: 25 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      name: `Реестр ${i + 1}`,
    }));
    const { provider, txQueries, access } = makeProvider({ visibleRegs: manyRegs });
    const q: WidgetQueryBody = {
      kind: 'kpi',
      source: 'registries',
      metric: 'tasks_overdue',
      period: '30d',
      builderQuery: {
        entity: 'registry_rows',
        measures: [{ fn: 'count' }],
        where: [],
        sortBy: 'value_desc',
        limit: 10,
      },
    };
    const res = await provider.executeBuilderQuery(q, REG_USER);
    expect(res.status).toBe('ok');
    expect(access.resolveVisibilityFilterMany).toHaveBeenCalledTimes(1);
    const serializedValues = JSON.stringify(txQueries[0]?.values ?? []);
    expect(serializedValues).toContain(manyRegs[0]!.id);
    expect(serializedValues).toContain(manyRegs[24]!.id);
    // В FROM присутствует LEFT JOIN projects для человекочитаемой подписи projectId.
    expect(txQueries[0]?.sql).toContain('LEFT JOIN "projects" p ON p."id" = rr."project_id"');
  });

  it('describeRegistries отдаёт каждому реестру только его привязанные колонки и drillDown применяет период', async () => {
    const { provider, txQueries } = makeProvider({
      visibleRegs: [
        { id: REG_A, name: 'Реестр А' },
        { id: REG_OTHER, name: 'Реестр Б' },
      ],
      bindings: [
        { targetId: REG_A, definition: { id: CF_ID, name: 'Поле А', type: 'text', settings: {} } },
        {
          targetId: REG_OTHER,
          definition: { id: CF_ID_B, name: 'Поле Б', type: 'number', settings: {} },
        },
      ],
      txRows: [{ cnt: 1 }],
    });
    const regs = await provider.describeRegistries(REG_USER);
    expect(regs.find((r) => r.id === REG_A)?.fields.map((f) => f.key)).toContain(`cf.${CF_ID}`);
    expect(regs.find((r) => r.id === REG_A)?.fields.map((f) => f.key)).not.toContain(
      `cf.${CF_ID_B}`,
    );
    expect(regs.find((r) => r.id === REG_OTHER)?.fields.map((f) => f.key)).toContain(
      `cf.${CF_ID_B}`,
    );

    const q: WidgetQueryBody = {
      kind: 'kpi',
      source: 'registries',
      metric: 'tasks_overdue',
      period: '30d',
    };
    await provider.drillDown({ query: q, limit: 10 }, REG_USER);
    // Границы периода (`rr."created_at" >= ...`) обязаны попасть в SQL drillDown.
    expect(txQueries[0]?.sql).toContain('rr."created_at" >=');
  });
});
