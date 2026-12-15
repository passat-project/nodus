import { describe, expect, it, vi } from 'vitest';

import { AbsenceRequestsRepository } from './absence-requests.repository.js';

/** Фабрика базовой строки отсутствия из Prisma для юнит-тестов репозитория. */
function makePrismaAbsenceRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'abs-1',
    userId: 'u-1',
    type: 'vacation',
    status: 'planned',
    startDate: new Date('2026-07-01T00:00:00Z'),
    endDate: new Date('2026-07-14T00:00:00Z'),
    startTime: null,
    endTime: null,
    substituteId: null,
    comment: 'Отпуск',
    decisionComment: null,
    decidedById: null,
    decidedAt: null,
    employeeSeenAt: null,
    employeeSeenTier: null,
    reminderSentAt: null,
    dueReminderSentAt: null,
    createdById: 'u-1',
    createdAt: new Date('2026-06-01T08:00:00Z'),
    updatedAt: new Date('2026-06-01T08:00:00Z'),
    ...overrides,
  };
}

/** Фабрика мок-PrismaService с отслеживанием вызовов `absence.findMany` и `updateMany`. */
function createPrismaMock() {
  const findMany = vi.fn().mockResolvedValue([]);
  const updateMany = vi.fn().mockResolvedValue({ count: 1 });
  return {
    prisma: { absence: { findMany, updateMany } },
    findMany,
    updateMany,
  };
}

describe('AbsenceRequestsRepository (#1485)', () => {
  it('findActivePlannedForInboxCounters фильтрует planned и маппит неизвестный тип в other', async () => {
    const { prisma, findMany } = createPrismaMock();
    findMany.mockResolvedValue([
      {
        id: 'a-1',
        userId: 'u-1',
        type: 'vacation',
        startDate: new Date('2026-07-10T00:00:00Z'),
      },
      {
        id: 'a-2',
        userId: 'u-2',
        type: 'unknown_legacy',
        startDate: new Date('2026-07-12T00:00:00Z'),
      },
    ]);
    const repo = new AbsenceRequestsRepository(prisma as never);
    const items = await repo.findActivePlannedForInboxCounters({
      userIds: ['u-1', 'u-2'],
      maxStartDate: '2026-08-01',
    });

    expect(items).toEqual([
      { id: 'a-1', userId: 'u-1', type: 'vacation', startDate: '2026-07-10' },
      { id: 'a-2', userId: 'u-2', type: 'other', startDate: '2026-07-12' },
    ]);
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it('findMineForCounters маппит типы, статусы и employeeSeenTier', async () => {
    const { prisma, findMany } = createPrismaMock();
    findMany.mockResolvedValue([
      {
        id: 'a-1',
        type: 'sick',
        status: 'rejected',
        startDate: new Date('2026-07-05T00:00:00Z'),
        employeeSeenTier: 'planned_normal',
      },
      {
        id: 'a-2',
        type: 'bad_type',
        status: 'bad_status',
        startDate: new Date('2026-07-06T00:00:00Z'),
        employeeSeenTier: 'bad_tier',
      },
    ]);
    const repo = new AbsenceRequestsRepository(prisma as never);
    const items = await repo.findMineForCounters('u-1', '2026-08-01');

    expect(items).toEqual([
      {
        id: 'a-1',
        type: 'sick',
        status: 'rejected',
        startDate: '2026-07-05',
        employeeSeenTier: 'planned_normal',
      },
      {
        id: 'a-2',
        type: 'other',
        status: 'confirmed',
        startDate: '2026-07-06',
        employeeSeenTier: null,
      },
    ]);
  });

  it('findInboxRequests пересекает userIds и departmentUserIds и коротко возвращает [] при пустом пересечении', async () => {
    const { prisma, findMany } = createPrismaMock();
    const repo = new AbsenceRequestsRepository(prisma as never);

    const empty = await repo.findInboxRequests({
      userIds: ['u-1'],
      departmentUserIds: ['u-2'],
      take: 20,
    });
    expect(empty).toEqual([]);
    expect(findMany).not.toHaveBeenCalled();

    findMany.mockResolvedValue([
      {
        ...makePrismaAbsenceRow(),
        user: {
          id: 'u-1',
          displayName: 'Иван Петров',
          avatarUrl: null,
          departmentId: 'dep-1',
          department: { name: 'ГИПы' },
        },
      },
    ]);

    const res = await repo.findInboxRequests({
      userIds: ['u-1', 'u-3'],
      departmentUserIds: ['u-1', 'u-2'],
      search: 'Иван',
      status: 'planned',
      type: 'vacation',
      take: 50,
    });
    expect(res).toHaveLength(1);
    expect(res[0]?.employee.departmentName).toBe('ГИПы');

    // Ветка без пересечения — только departmentUserIds + noDepartmentOnly.
    await repo.findInboxRequests({
      departmentUserIds: ['u-1'],
      noDepartmentOnly: true,
      take: 10,
    });
    expect(findMany).toHaveBeenCalledTimes(2);
  });

  it('findMineRequests и findOwnedByIds возвращают записи сотрудника', async () => {
    const { prisma, findMany } = createPrismaMock();
    findMany.mockResolvedValueOnce([
      {
        ...makePrismaAbsenceRow({ status: 'confirmed' }),
        user: {
          id: 'u-1',
          displayName: 'Анна',
          avatarUrl: null,
          departmentId: null,
          department: null,
        },
      },
    ]);
    const repo = new AbsenceRequestsRepository(prisma as never);
    const mine = await repo.findMineRequests({
      userId: 'u-1',
      status: 'confirmed',
      type: 'vacation',
      take: 100,
    });
    expect(mine).toHaveLength(1);
    expect(mine[0]?.employee.departmentName).toBeNull();

    // Пустой список ID в findOwnedByIds не дергает БД.
    expect(await repo.findOwnedByIds('u-1', [])).toEqual([]);
    findMany.mockResolvedValueOnce([makePrismaAbsenceRow()]);
    const owned = await repo.findOwnedByIds('u-1', ['abs-1']);
    expect(owned).toHaveLength(1);
    expect(owned[0]?.id).toBe('abs-1');
  });

  it('findDepartmentPeerAbsences отфильтровывает записи без departmentId', async () => {
    const { prisma, findMany } = createPrismaMock();
    const repo = new AbsenceRequestsRepository(prisma as never);
    expect(await repo.findDepartmentPeerAbsences([], '2026-07-01', '2026-07-31')).toEqual([]);

    findMany.mockResolvedValue([
      {
        userId: 'u-2',
        startDate: new Date('2026-07-02T00:00:00Z'),
        endDate: null,
        user: { departmentId: 'dep-1' },
      },
      {
        userId: 'u-3',
        startDate: new Date('2026-07-03T00:00:00Z'),
        endDate: new Date('2026-07-04T00:00:00Z'),
        user: { departmentId: null },
      },
    ]);
    const peers = await repo.findDepartmentPeerAbsences(['dep-1'], '2026-07-01', '2026-07-31');
    expect(peers).toEqual([
      { userId: 'u-2', departmentId: 'dep-1', startDate: '2026-07-02', endDate: null },
    ]);
  });

  it('markEmployeeSeenBatch, findPlannedReminderCandidates, claimReminderMark и fail-closed по absenteeism', async () => {
    const { prisma, findMany, updateMany } = createPrismaMock();
    const repo = new AbsenceRequestsRepository(prisma as never);
    const now = new Date('2026-07-01T06:00:00Z');

    // Fail-closed: type=absenteeism никогда не делает запрос в БД и возвращает [].
    expect(await repo.findInboxRequests({ type: 'absenteeism', take: 20 })).toEqual([]);
    expect(await repo.findMineRequests({ userId: 'u-1', type: 'absenteeism', take: 20 })).toEqual(
      [],
    );
    expect(findMany).not.toHaveBeenCalled();

    const count = await repo.markEmployeeSeenBatch(['abs-1'], 'u-1', 'confirmed', 'confirmed', now);
    expect(count).toBe(1);
    expect(await repo.markEmployeeSeenBatch([], 'u-1', 'confirmed', 'confirmed', now)).toBe(0);

    findMany.mockResolvedValue([makePrismaAbsenceRow()]);
    const candidates = await repo.findPlannedReminderCandidates('2026-08-01', 100, 'abs-0');
    expect(candidates).toHaveLength(1);

    updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    expect(
      await repo.claimReminderMark(
        'abs-1',
        'normal',
        '2026-07-01',
        'vacation',
        now,
        prisma as never,
      ),
    ).toBe(true);
    expect(
      await repo.claimReminderMark(
        'abs-1',
        'urgent',
        '2026-07-01',
        'vacation',
        now,
        prisma as never,
      ),
    ).toBe(false);
  });
});
