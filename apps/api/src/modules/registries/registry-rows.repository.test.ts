import { describe, expect, it, vi } from 'vitest';

import { Prisma } from '../../generated/prisma/client.js';
import type { FeatureFlagService } from '../../core/feature-flags/feature-flag.service.js';
import type { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import type { CustomFieldRegistry } from '../custom-fields/ports/custom-field-registry.port.js';
import { RegistryReaderProvider } from './providers/registry-reader.provider.js';
import type { RegistriesRepository } from './registries.repository.js';
import type { RegistryAccessService } from './registry-access.service.js';
import {
  buildRegistryRowsWhereSql,
  registryRowListSqlContext,
  RegistryRowsRepository,
} from './registry-rows.repository.js';

const REG_ID = '00000000-0000-4000-8000-000000000010';
const ROW_ID = '00000000-0000-4000-8000-000000000020';
const PROJ_ID = '00000000-0000-4000-8000-000000000030';
const NODE_ID = '00000000-0000-4000-8000-000000000031';
const TASK_ID = '00000000-0000-4000-8000-000000000040';
const LETTER_ID = '00000000-0000-4000-8000-000000000050';
const FIELD_ID = '00000000-0000-4000-8000-000000000101';
const NOW = new Date('2026-12-03T10:00:00.000Z');

/** Собирает строковое представление Prisma.Sql для проверки предикатов. */
function sqlText(sql: Prisma.Sql): string {
  return sql.strings.join('?');
}

/** Создаёт мок PrismaService и TransactionClient для тестов репозитория. */
function makePrisma() {
  const registryRow = {
    findMany: vi.fn(async () => []),
    findFirst: vi.fn(async () => null),
    findUnique: vi.fn(async () => null),
    create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => data),
    update: vi.fn(async ({ where, data }: { where: unknown; data: unknown }) => ({ where, data })),
    delete: vi.fn(async () => undefined),
  };
  const prisma = {
    $queryRaw: vi.fn(async (): Promise<unknown[]> => []),
    $executeRaw: vi.fn(async () => 0),
    registryRow,
  };
  return {
    prisma,
    repo: new RegistryRowsRepository(prisma as unknown as PrismaService),
    registryRow,
  };
}

describe('registryRowListSqlContext & buildRegistryRowsWhereSql (#636)', () => {
  it('строится SQL-контекст с системными выражениями для registry_row', () => {
    const ctx = registryRowListSqlContext(new Map());
    expect(ctx.entity).toBe('registry_row');
    expect(ctx.systemExpr.createdAt?.cast).toBe('timestamptz');
    expect(ctx.systemExpr.author?.cast).toBe('text');
    expect(ctx.systemExpr.project).toBeDefined();
    expect(ctx.systemExpr.folder).toBeDefined();
    expect(ctx.systemExpr.task).toBeDefined();
  });

  it('buildRegistryRowsWhereSql: добавляет секретные проекты/задачи/письма/папки, рамки scope, поиск и extraFilter', () => {
    const scopes = ['project', 'node', 'task', 'letter'] as const;
    for (const kind of scopes) {
      const sql = buildRegistryRowsWhereSql({
        registryId: REG_ID,
        visibility: {
          hiddenProjectIds: [PROJ_ID],
          hiddenTaskIds: [TASK_ID],
          hiddenLetterIds: [ROW_ID],
          hiddenNodeIds: [NODE_ID],
        },
        scope: { kind, id: NODE_ID },
        search: '100% тест',
        extraFilter: Prisma.sql`1 = 1`,
      });
      const text = sqlText(sql);
      expect(text).toContain('r.registry_id =');
      expect(text).toContain('r.project_id IS NULL OR NOT (r.project_id = ANY(');
      expect(text).toContain('r.task_id IS NULL OR NOT (r.task_id = ANY(');
      expect(text).toContain('r.letter_id IS NULL OR NOT (r.letter_id = ANY(');
      expect(text).toContain('r.node_id IS NULL OR NOT (r.node_id = ANY(');
      expect(text).toContain(`r.${kind === 'node' ? 'node_id' : `${kind}_id`} =`);
      expect(text).toContain('r.custom_fields::text ILIKE');
      expect(text).toContain('1 = 1');
      expect(sql.values).toContain('%100\\% тест%');
    }
  });
});

describe('RegistryRowsRepository (#636)', () => {
  it('page: вызывает $queryRaw с keyset-курсором и нормализует Date/bigint/null в sortValues', async () => {
    const { prisma, repo } = makePrisma();
    prisma.$queryRaw.mockResolvedValueOnce([{ id: ROW_ID, s0: NOW, s1: 5n, s2: null }]);
    const ctx = registryRowListSqlContext(new Map());
    const where = buildRegistryRowsWhereSql({
      registryId: REG_ID,
      visibility: { hiddenProjectIds: [], hiddenTaskIds: [] },
    });

    const page1 = await repo.page(where, [], undefined, 25, ctx);
    expect(page1).toEqual({ ids: [ROW_ID], sortValues: [[NOW.toISOString()]] });

    prisma.$queryRaw.mockResolvedValueOnce([{ id: ROW_ID, s0: 'abc', s1: 7n }]);
    const page2 = await repo.page(
      where,
      [
        { field: 'author', dir: 'asc' },
        { field: 'project', dir: 'desc' },
      ],
      { o: ['a', null], id: ROW_ID },
      10,
      ctx,
    );
    expect(page2).toEqual({ ids: [ROW_ID], sortValues: [['abc', 7]] });
  });

  it('totals, groups и countWhere: возвращают агрегаты и нормализованные бакеты', async () => {
    const { prisma, repo } = makePrisma();
    const ctx = registryRowListSqlContext(new Map());
    const where = buildRegistryRowsWhereSql({
      registryId: REG_ID,
      visibility: { hiddenProjectIds: [], hiddenTaskIds: [] },
    });

    prisma.$queryRaw.mockResolvedValueOnce([]);
    expect(await repo.totals(where, [], ctx)).toEqual({ count: 0 });

    prisma.$queryRaw.mockResolvedValueOnce([{ count: 3, t0: 120 }]);
    expect(await repo.totals(where, [{ fn: 'count' }], ctx)).toEqual({
      count: 3,
      t0: 120,
    });

    prisma.$queryRaw.mockResolvedValueOnce([{ key: 12n, count: 4, t0: 50 }]);
    expect(await repo.groups(where, 'author', [{ fn: 'count' }], ctx)).toEqual([
      { key: 12, count: 4, totals: [50] },
    ]);

    prisma.$queryRaw.mockResolvedValueOnce([{ count: 9 }]);
    expect(await repo.countWhere(where)).toBe(9);
  });

  it('findManyByIds, findById, findByRowId и findActiveInScope: делегируют в Prisma и поддерживают фильтры рамок', async () => {
    const { repo, registryRow } = makePrisma();
    expect(await repo.findManyByIds([])).toEqual([]);
    expect(registryRow.findMany).not.toHaveBeenCalled();

    await repo.findManyByIds([ROW_ID]);
    expect(registryRow.findMany).toHaveBeenCalledWith({ where: { id: { in: [ROW_ID] } } });

    await repo.findById(REG_ID, ROW_ID);
    expect(registryRow.findFirst).toHaveBeenCalledWith({
      where: { id: ROW_ID, registryId: REG_ID },
    });

    await repo.findByRowId(ROW_ID);
    expect(registryRow.findUnique).toHaveBeenCalledWith({ where: { id: ROW_ID } });

    await repo.findActiveInScope({
      registryId: REG_ID,
      projectId: PROJ_ID,
      nodeId: NODE_ID,
      taskId: TASK_ID,
      letterId: LETTER_ID,
      limit: 50,
      orderDir: 'desc',
    });
    expect(registryRow.findMany).toHaveBeenLastCalledWith({
      where: {
        registryId: REG_ID,
        projectId: PROJ_ID,
        nodeId: NODE_ID,
        taskId: TASK_ID,
        letterId: LETTER_ID,
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 50,
    });
  });

  it('create, updateCustomFields, deleteById, countWithField и removeFieldKey работают через tx и prisma', async () => {
    const { prisma, repo, registryRow } = makePrisma();
    const tx = {
      registryRow,
      $queryRaw: vi.fn(async () => [{ count: 5 }]),
      $executeRaw: vi.fn(async () => 3),
    } as unknown as TransactionClient;

    await repo.create(
      {
        id: ROW_ID,
        registryId: REG_ID,
        projectId: null,
        nodeId: null,
        taskId: null,
        letterId: null,
        customFields: { [FIELD_ID]: '1' },
        createdBy: PROJ_ID,
      },
      tx,
    );
    expect(registryRow.create).toHaveBeenCalledTimes(1);

    await repo.updateCustomFields(ROW_ID, { [FIELD_ID]: '2' }, tx);
    expect(registryRow.update).toHaveBeenCalledWith({
      where: { id: ROW_ID },
      data: { customFields: { [FIELD_ID]: '2' } },
    });

    await repo.deleteById(ROW_ID, tx);
    expect(registryRow.delete).toHaveBeenCalledWith({ where: { id: ROW_ID } });

    expect(await repo.countWithField(FIELD_ID, tx)).toBe(5);
    expect(await repo.removeFieldKey(FIELD_ID, tx)).toBe(3);

    prisma.$queryRaw.mockResolvedValueOnce([]);
    expect(await repo.countWithField(FIELD_ID)).toBe(0);
  });

  it('hasForNode и RegistryReaderProvider.hasRowsForNode: проверяют строки папки даже при выключенном флаге registries', async () => {
    const { repo, registryRow } = makePrisma();
    registryRow.findFirst
      .mockResolvedValueOnce({ id: ROW_ID } as never)
      .mockResolvedValueOnce(null);

    expect(await repo.hasForNode(NODE_ID)).toBe(true);
    expect(registryRow.findFirst).toHaveBeenLastCalledWith({
      where: { nodeId: NODE_ID },
      select: { id: true },
    });
    expect(await repo.hasForNode(NODE_ID)).toBe(false);

    const flags = { isEnabled: vi.fn(async () => false) };
    const provider = new RegistryReaderProvider(
      {} as RegistriesRepository,
      repo,
      {} as RegistryAccessService,
      {} as CustomFieldRegistry,
      flags as unknown as FeatureFlagService,
    );
    registryRow.findFirst.mockResolvedValueOnce({ id: ROW_ID } as never);
    expect(await provider.hasRowsForNode(NODE_ID)).toBe(true);
    expect(flags.isEnabled).not.toHaveBeenCalled();
  });
});
