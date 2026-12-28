import { describe, expect, it, vi } from 'vitest';

import type { PrismaService } from '../database/prisma.service.js';
import { OrgStructureProvider } from './org-structure.provider.js';

/** Фабрика мока PrismaService и инстанса OrgStructureProvider для тестов портов оргструктуры. */
function make() {
  const prisma = {
    user: { findUnique: vi.fn(), findMany: vi.fn() },
    department: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
  };
  return { provider: new OrgStructureProvider(prisma as never), prisma };
}

describe('OrgStructureProvider — решающие (#433)', () => {
  it('managersOf: ближайший на каждого, пустой вход — без запроса', async () => {
    const { provider, prisma } = make();
    await expect(provider.managersOf([])).resolves.toEqual(new Map());
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    prisma.$queryRaw.mockResolvedValue([
      { origin: 'u-1', managerId: 'm-1' },
      { origin: 'u-2', managerId: 'm-2' },
    ] as never);
    await expect(provider.managersOf(['u-1', 'u-2', 'u-1'])).resolves.toEqual(
      new Map([
        ['u-1', 'm-1'],
        ['u-2', 'm-2'],
      ]),
    );
  });
});

describe('OrgStructureProvider — руководители подразделений (#436)', () => {
  it('headsOf: руководитель каждого подразделения, пустой вход — без запроса', async () => {
    const { provider, prisma } = make();
    await expect(provider.headsOf([])).resolves.toEqual(new Map());
    expect(prisma.department.findMany).not.toHaveBeenCalled();

    prisma.department.findMany.mockResolvedValue([
      { id: 'd-1', headId: 'u-1' },
      { id: 'd-2', headId: null },
    ] as never);

    // Подразделение без руководителя пары не даёт: исполнителя по такому
    // правилу нет (шаг откажет `people_empty`).
    await expect(provider.headsOf(['d-1', 'd-2', 'd-1'])).resolves.toEqual(
      new Map([['d-1', 'u-1']]),
    );
    expect(prisma.department.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: ['d-1', 'd-2'] },
        isActive: true,
        kind: 'management',
        head: { is: { status: 'active' } },
      },
      select: { id: true, headId: true },
    });
  });
});

/**
 * Юнит-тесты расширенного метода `departmentAncestorIds` порта оргструктуры (#1208):
 * проверяет передачу `userId`, использование транзакции `tx` и извлечение цепочки UUID.
 */
describe('OrgStructureProvider.departmentAncestorIds', () => {
  it('возвращает цепочку ID подразделений от отдела сотрудника к корню', async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValue([
        { id: '00000000-0000-4000-8000-000000000002' },
        { id: '00000000-0000-4000-8000-000000000001' },
      ]);
    const prisma = { $queryRaw: queryRaw } as unknown as PrismaService;
    const provider = new OrgStructureProvider(prisma);

    const ids = await provider.departmentAncestorIds('00000000-0000-4000-8000-000000000010');

    expect(ids).toEqual([
      '00000000-0000-4000-8000-000000000002',
      '00000000-0000-4000-8000-000000000001',
    ]);
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it('использует переданный TransactionClient вместо основного PrismaService', async () => {
    const prismaQuery = vi.fn();
    const txQuery = vi.fn().mockResolvedValue([{ id: '00000000-0000-4000-8000-000000000003' }]);
    const prisma = { $queryRaw: prismaQuery } as unknown as PrismaService;
    const tx = { $queryRaw: txQuery } as unknown as Parameters<
      OrgStructureProvider['departmentAncestorIds']
    >[1];
    const provider = new OrgStructureProvider(prisma);

    const ids = await provider.departmentAncestorIds('00000000-0000-4000-8000-000000000010', tx);

    expect(ids).toEqual(['00000000-0000-4000-8000-000000000003']);
    expect(prismaQuery).not.toHaveBeenCalled();
    expect(txQuery).toHaveBeenCalledTimes(1);
  });
});

describe('OrgStructureProvider.departmentsOf (#1319)', () => {
  it('возвращает активные управленческие подразделения пачки сотрудников одним запросом', async () => {
    const { provider, prisma } = make();
    await expect(provider.departmentsOf([])).resolves.toEqual(new Map());
    expect(prisma.user.findMany).not.toHaveBeenCalled();

    prisma.user.findMany.mockResolvedValue([
      { id: 'u-1', department: { id: 'd-1', kind: 'management', isActive: true } },
      { id: 'u-2', department: { id: 'd-2', kind: 'legal', isActive: true } },
      { id: 'u-3', department: { id: 'd-3', kind: 'management', isActive: false } },
      { id: 'u-4', department: null },
    ] as never);

    await expect(provider.departmentsOf(['u-1', 'u-2', 'u-3', 'u-4', 'u-1'])).resolves.toEqual(
      new Map([
        ['u-1', 'd-1'],
        ['u-2', null],
        ['u-3', null],
        ['u-4', null],
      ]),
    );
    expect(prisma.user.findMany).toHaveBeenCalledTimes(1);
  });
});

describe('OrgStructureProvider.subordinateIds (W17-29)', () => {
  it('ограничивает обход led только управленческими активными подразделениями (kind = management)', async () => {
    const { provider, prisma } = make();
    prisma.$queryRaw.mockResolvedValue([{ id: 'u-sub' }, { id: 'u-head' }] as never);

    const result = await provider.subordinateIds('u-head');
    expect(result).toEqual(['u-sub']);

    const callArg = prisma.$queryRaw.mock.calls[0]![0] as {
      strings?: readonly string[];
      sql?: string;
    };
    const sql = callArg.sql ?? (callArg.strings ?? []).join('?');
    const managementMatches = sql.match(/d\.kind = 'management'/g) ?? [];
    expect(managementMatches.length).toBeGreaterThanOrEqual(2);
  });

  it('разделяет own_head/own_deputy, исключает начальника и коллег-замов отдела, и фильтрует только active (W9-07)', async () => {
    const { provider, prisma } = make();
    prisma.$queryRaw.mockResolvedValue([{ id: 'u-worker' }] as never);

    await expect(provider.subordinateIds('u-deputy')).resolves.toEqual(['u-worker']);

    const callArg = prisma.$queryRaw.mock.calls[0]![0] as {
      strings?: readonly string[];
      sql?: string;
    };
    const sql = callArg.sql ?? (callArg.strings ?? []).join('?');
    expect(sql).toContain('own_head AS');
    expect(sql).toContain('own_deputy AS');
    expect(sql).toContain('descendants AS');
    expect(sql).toContain('od.head_id IS NULL OR u.id <> od.head_id');
    expect(sql).toContain('AND NOT EXISTS');
    expect(sql).toContain("JOIN users u ON u.id = chain.id AND u.status = 'active'");
    expect((sql.match(/u\.status = 'active'/g) ?? []).length).toBeGreaterThanOrEqual(3);
  });
});

describe('OrgStructureProvider.departmentColleagueIds (#1961)', () => {
  it('возвращает активных сотрудников того же управленческого отдела без head_id другого отдела', async () => {
    const { provider, prisma } = make();
    prisma.$queryRaw.mockResolvedValue([{ id: 'u-1' }, { id: 'u-2' }] as never);

    await expect(provider.departmentColleagueIds('u-1')).resolves.toEqual(['u-1', 'u-2']);

    const callArg = prisma.$queryRaw.mock.calls[0]![0] as {
      strings?: readonly string[];
      sql?: string;
    };
    const sql = callArg.sql ?? (callArg.strings ?? []).join('?');
    expect(sql).toContain("d.kind = 'management'");
    expect(sql).toContain("u.status = 'active'");
    expect(sql).not.toContain('md.head_id');
  });

  it('при переданном tx обходит кэш и читает строго через tx, не обращаясь к пулу prisma', async () => {
    const { provider, prisma } = make();
    prisma.$queryRaw.mockResolvedValue([{ id: 'u-cached' }] as never);
    // Сначала прогреваем кэш обычным вызовом.
    await expect(provider.departmentColleagueIds('u-1')).resolves.toEqual(['u-cached']);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);

    const txQuery = vi.fn().mockResolvedValue([{ id: 'u-tx' }]);
    const tx = { $queryRaw: txQuery } as unknown as Parameters<
      OrgStructureProvider['departmentColleagueIds']
    >[1];
    await expect(provider.departmentColleagueIds('u-1', tx)).resolves.toEqual(['u-tx']);
    expect(txQuery).toHaveBeenCalledTimes(1);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });
});
