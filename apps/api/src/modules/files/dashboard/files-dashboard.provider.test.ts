import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser, type WidgetQueryBody } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { PrismaService } from '../../../core/database/prisma.service.js';
import { FilesDashboardProvider } from './files-dashboard.provider.js';

const USER_A: AuthUser = {
  id: '00000000-0000-4000-8000-0000000000a1',
  email: 'a@nodus.local',
  displayName: 'Алиса А.А.',
  permissions: [],
};

const ADMIN: AuthUser = {
  id: '00000000-0000-4000-8000-0000000000b2',
  email: 'admin@nodus.local',
  displayName: 'Администратор',
  permissions: [Permission.PORTAL_SETTINGS_MANAGE],
};

/** Разворачивает аргументы `$queryRaw` в плоскую пару `{ sql, values }`. */
function captureRaw(first: unknown, ...rest: unknown[]) {
  const q = Array.isArray(first)
    ? Prisma.sql(first as unknown as TemplateStringsArray, ...rest)
    : (first as Prisma.Sql);
  return { sql: q.sql, values: [...q.values] };
}

/** Мок Prisma для прямого `$queryRaw` и транзакционного BI-движка. */
function makePrismaSpy(
  rawRows: unknown[] = [{ bytes: 2097152 }],
  txRows: unknown[] = [{ val: 3, currencies: 0 }],
) {
  const txQueries: { sql: string; values: unknown[] }[] = [];
  const rawQueries: { sql: string; values: unknown[] }[] = [];
  const tx = {
    $executeRawUnsafe: vi.fn().mockResolvedValue(0),
    $queryRaw: vi.fn().mockImplementation((first: unknown, ...rest: unknown[]) => {
      txQueries.push(captureRaw(first, ...rest));
      return Promise.resolve(txRows);
    }),
  };
  const prisma = {
    $queryRaw: vi.fn().mockImplementation((first: unknown, ...rest: unknown[]) => {
      rawQueries.push(captureRaw(first, ...rest));
      return Promise.resolve(rawRows);
    }),
    $transaction: vi.fn().mockImplementation((fn: (t: typeof tx) => unknown) => fn(tx)),
  } as unknown as PrismaService;
  return { prisma, rawQueries, txQueries };
}

/** Тесты RLS-изоляции BI-провайдера файлов (`FilesDashboardProvider`, #1466, I8). */
describe('FilesDashboardProvider (#1466)', () => {
  it('ограничивает SQL-выборку только файлами самого пользователя без прав администратора', async () => {
    const { prisma, txQueries } = makePrismaSpy(undefined, [{ bytes: 2097152 }]);
    const provider = new FilesDashboardProvider(prisma);

    const res = await provider.execute(
      { kind: 'kpi', source: 'files', metric: 'files_storage_bytes_total', period: 'all' },
      USER_A,
    );

    expect(res.status).toBe('ok');
    expect(txQueries).toHaveLength(1);
    expect(txQueries[0]?.sql).toContain('f."owner_id"');
    expect(txQueries[0]?.values).toContain(USER_A.id);
  });

  it('роль с ROLE_MANAGE без PORTAL_SETTINGS_MANAGE ограничена только собственными файлами (#1709)', async () => {
    const { prisma, txQueries } = makePrismaSpy(undefined, [{ bytes: 1048576 }]);
    const provider = new FilesDashboardProvider(prisma);
    const roleManager: AuthUser = { ...USER_A, permissions: [Permission.ROLE_MANAGE] };

    await provider.execute(
      { kind: 'kpi', source: 'files', metric: 'files_storage_bytes_total', period: 'all' },
      roleManager,
    );

    expect(txQueries).toHaveLength(1);
    expect(txQueries[0]?.sql).toContain('f."owner_id"');
    expect(txQueries[0]?.values).toContain(roleManager.id);
  });

  it('отдаёт админу с PORTAL_SETTINGS_MANAGE глобальный агрегат files_storage_bytes_total с фильтром file_usage_index (#1709)', async () => {
    const { prisma, txQueries } = makePrismaSpy(undefined, [{ bytes: 5242880 }]);
    const provider = new FilesDashboardProvider(prisma);

    const res = await provider.execute(
      { kind: 'kpi', source: 'files', metric: 'files_storage_bytes_total', period: 'all' },
      ADMIN,
    );

    expect(res.status).toBe('ok');
    expect(res.data).toMatchObject({ kind: 'kpi', value: 5, unit: 'МБ' });
    expect(txQueries[0]?.sql).not.toContain('f."owner_id"');
    expect(txQueries[0]?.sql).toContain('"file_usage_index"');
  });

  it('в executeBuilderQuery и drillDown даже для админа с PORTAL_SETTINGS_MANAGE ограничивает выборку f."owner_id" = actor.id', async () => {
    const { prisma, txQueries } = makePrismaSpy();
    const provider = new FilesDashboardProvider(prisma);
    const builderQuery: WidgetQueryBody = {
      kind: 'kpi',
      source: 'files',
      metric: 'files_storage_bytes_total',
      period: 'all',
      builderQuery: {
        entity: 'files',
        measures: [{ fn: 'count' }],
        where: [],
        sortBy: 'value_desc',
        limit: 10,
      },
    };

    await provider.executeBuilderQuery(builderQuery, ADMIN);
    expect(txQueries[0]?.sql).toContain('f."owner_id"');
    expect(txQueries[0]?.values).toContain(ADMIN.id);

    txQueries.length = 0;
    await provider.drillDown({ query: builderQuery, limit: 20 }, ADMIN);
    expect(txQueries).toHaveLength(1);
    expect(txQueries[0]?.sql).toContain('COUNT(*) OVER()');
    expect(txQueries[0]?.sql).toContain('f."owner_id"');
    expect(txQueries[0]?.values).toContain(ADMIN.id);

    txQueries.length = 0;
    await provider.executeBuilderQuery(builderQuery, USER_A);
    expect(txQueries[0]?.sql).toContain('f."owner_id"');
    expect(txQueries[0]?.values).toContain(USER_A.id);
  });
});
