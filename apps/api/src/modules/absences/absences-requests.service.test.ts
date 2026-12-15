import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ABSENCE_EVENTS, DEFAULT_ABSENCE_SETTINGS, ErrorCode, Permission } from '@nodus/contracts';

import type { AbsenceScope } from './absence-access.service.js';
import type { AbsenceWithEmployeeRecord } from './absence-requests.repository.js';
import { AbsencesRequestsService } from './absences-requests.service.js';
import type { AbsenceRecord } from './absences.repository.js';

const HR = '00000000-0000-4000-8000-000000000001';
const ANNA = '00000000-0000-4000-8000-000000000002';
const BORIS = '00000000-0000-4000-8000-000000000003';
const DEPT = '00000000-0000-4000-8000-000000000101';
const A1 = '00000000-0000-4000-8000-0000000000a1';
const A2 = '00000000-0000-4000-8000-0000000000a2';
const VAC = '00000000-0000-4000-8000-0000000000b1';

const NOW = new Date('2026-12-01T09:00:00.000Z'); // Вторник

const actor = (id = HR, permissions: string[] = [Permission.DIRECTORY_READ]) => ({
  id,
  email: `${id}@example.test`,
  displayName: id,
  permissions,
});

const baseRecord = (patch: Partial<AbsenceRecord> = {}): AbsenceRecord => ({
  id: A1,
  userId: ANNA,
  type: 'vacation',
  status: 'planned',
  startDate: '2026-12-02',
  endDate: '2026-12-05',
  startTime: null,
  endTime: null,
  comment: null,
  substituteId: null,
  createdById: ANNA,
  decisionComment: null,
  decidedById: null,
  decidedAt: null,
  employeeSeenAt: null,
  employeeSeenTier: null,
  reminderSentAt: null,
  dueReminderSentAt: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...patch,
});

const withEmployee = (
  patch: Partial<AbsenceWithEmployeeRecord> = {},
): AbsenceWithEmployeeRecord => ({
  ...baseRecord(patch),
  employee: patch.employee ?? {
    id: patch.userId ?? ANNA,
    displayName: 'Анна',
    avatarUrl: null,
    departmentId: DEPT,
    departmentName: 'ГИПы',
  },
});

const scope = (patch: Partial<AbsenceScope> = {}): AbsenceScope => ({
  actorId: HR,
  all: false,
  subordinateIds: new Set(),
  canApprove: false,
  ...patch,
});

describe('AbsencesRequestsService (#1485)', () => {
  const requestsRepo = {
    findActivePlannedForInboxCounters: vi.fn(),
    findMineForCounters: vi.fn(),
    findInboxRequests: vi.fn(),
    findMineRequests: vi.fn(),
    findDepartmentPeerAbsences: vi.fn(),
    findOwnedByIds: vi.fn(),
    markEmployeeSeenBatch: vi.fn(),
  };
  const absences = { findWindow: vi.fn(), lockUser: vi.fn() };
  const queries = { toDtos: vi.fn() };
  const access = { scopeOf: vi.fn() };
  const settingsService = { get: vi.fn() };
  const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
  const eventBus = { emit: vi.fn() };
  const profiles = {
    findRefs: vi.fn(),
    findIdsByDepartments: vi.fn(),
    findIdsByDepartment: vi.fn(),
  };
  let service: AbsencesRequestsService;

  beforeEach(() => {
    vi.clearAllMocks();
    access.scopeOf.mockResolvedValue(scope());
    settingsService.get.mockResolvedValue({ ...DEFAULT_ABSENCE_SETTINGS, updatedAt: null });
    requestsRepo.findActivePlannedForInboxCounters.mockResolvedValue([]);
    requestsRepo.findMineForCounters.mockResolvedValue([]);
    requestsRepo.findInboxRequests.mockResolvedValue([]);
    requestsRepo.findMineRequests.mockResolvedValue([]);
    requestsRepo.findDepartmentPeerAbsences.mockResolvedValue([]);
    requestsRepo.findOwnedByIds.mockResolvedValue([]);
    requestsRepo.markEmployeeSeenBatch.mockResolvedValue(1);
    absences.findWindow.mockResolvedValue([]);
    absences.lockUser.mockResolvedValue(undefined);
    profiles.findRefs.mockResolvedValue([]);
    profiles.findIdsByDepartments.mockResolvedValue([ANNA]);
    queries.toDtos.mockImplementation(async (rows: AbsenceRecord[]) =>
      rows.map((r) => ({ id: r.id, userId: r.userId, type: r.type, status: r.status })),
    );
    service = new AbsencesRequestsService(
      requestsRepo as never,
      absences as never,
      queries as never,
      access as never,
      settingsService as never,
      txRunner as never,
      eventBus as never,
      profiles as never,
    );
  });

  it('counters: раскладывает inbox и mine по 4 уровням, суммирует в buckets и пропускает просмотренные', async () => {
    access.scopeOf.mockResolvedValue(scope({ all: true, canApprove: true }));
    requestsRepo.findActivePlannedForInboxCounters.mockResolvedValue([
      { id: A1, userId: ANNA, type: 'vacation', startDate: '2026-12-03' }, // urgent (<= 3 раб. дня)
      { id: A2, userId: BORIS, type: 'vacation', startDate: '2026-12-15' }, // normal (в 21-дневном окне)
    ]);
    requestsRepo.findMineForCounters.mockResolvedValue([
      {
        id: 'm1',
        type: 'vacation',
        status: 'rejected',
        startDate: '2026-12-20',
        employeeSeenTier: null,
      }, // important
      {
        id: 'm2',
        type: 'sick',
        status: 'confirmed',
        startDate: '2026-12-10',
        employeeSeenTier: null,
      }, // quiet
      {
        id: 'm3',
        type: 'vacation',
        status: 'planned',
        startDate: '2026-12-15',
        employeeSeenTier: null,
      }, // normal
      {
        id: 'm4',
        type: 'vacation',
        status: 'rejected',
        startDate: '2026-12-25',
        employeeSeenTier: 'rejected',
      }, // уже просмотрен
    ]);

    const res = await service.counters(actor(), NOW);

    expect(res).toEqual({
      inbox: { urgent: 0, important: 1, normal: 1, quiet: 0 },
      mine: { urgent: 0, important: 1, normal: 1, quiet: 1 },
      buckets: { urgent: 0, important: 2, normal: 2, quiet: 1 },
      canApprove: true,
    });
  });

  it('counters: без canApprove inbox всегда 0', async () => {
    access.scopeOf.mockResolvedValue(scope({ all: true, canApprove: false }));
    const res = await service.counters(actor(), NOW);
    expect(requestsRepo.findActivePlannedForInboxCounters).not.toHaveBeenCalled();
    expect(res.inbox).toEqual({ urgent: 0, important: 0, normal: 0, quiet: 0 });
    expect(res.canApprove).toBe(false);
  });

  it('list(inbox): без canApprove — 403 FORBIDDEN', async () => {
    await expect(
      service.list({ tab: 'inbox', range: 'all', status: 'all', limit: 50 }, actor(), NOW),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
  });

  it('list(inbox): батч-обогащает departmentOverlapCount (учитывая открытый больничный) и overlappingVacations (ст. 171)', async () => {
    access.scopeOf.mockResolvedValue(scope({ all: true, canApprove: true }));
    const sickOpen = withEmployee({
      id: A1,
      userId: ANNA,
      type: 'sick',
      status: 'planned',
      startDate: '2026-12-05',
      endDate: null,
    });
    requestsRepo.findInboxRequests.mockResolvedValue([sickOpen]);
    requestsRepo.findDepartmentPeerAbsences.mockResolvedValue([
      { userId: ANNA, departmentId: DEPT, startDate: '2026-12-05', endDate: null }, // сам сотрудник не считается
      { userId: BORIS, departmentId: DEPT, startDate: '2026-12-20', endDate: null }, // пересекается с открытым больничным
    ]);
    absences.findWindow.mockResolvedValue([
      baseRecord({
        id: VAC,
        userId: ANNA,
        type: 'vacation',
        status: 'confirmed',
        startDate: '2026-12-01',
        endDate: '2026-12-10',
      }),
    ]);

    const res = await service.list(
      { tab: 'inbox', range: 'all', status: 'planned', departmentId: DEPT, limit: 50 },
      actor(),
      NOW,
    );

    expect(profiles.findIdsByDepartments).toHaveBeenCalledWith([DEPT]);
    expect(res.items).toHaveLength(1);
    expect(res.items[0]?.departmentOverlapCount).toBe(1);
    expect(res.items[0]?.overlappingVacations).toEqual([
      { id: VAC, startDate: '2026-12-01', endDate: '2026-12-10', overlapDays: 6, canCut: true },
    ]);
  });

  it('list(mine): range=urgent включает непрочитанный отказ; сортирует unread сверху', async () => {
    const readPlannedLater = withEmployee({
      id: A1,
      userId: HR,
      status: 'planned',
      startDate: '2026-12-20',
      employeeSeenTier: 'planned_normal',
    });
    const unreadRejected = withEmployee({
      id: A2,
      userId: HR,
      status: 'rejected',
      startDate: '2026-12-28',
      decidedAt: new Date('2026-11-30T10:00:00.000Z'),
      employeeSeenTier: null,
    });
    const readConfirmedOld = withEmployee({
      id: '00000000-0000-4000-8000-0000000000a9',
      userId: HR,
      status: 'confirmed',
      startDate: '2026-10-01',
      employeeSeenTier: 'confirmed',
    });
    requestsRepo.findMineRequests.mockResolvedValue([
      readPlannedLater,
      unreadRejected,
      readConfirmedOld,
    ]);

    const urgentOnly = await service.list(
      { tab: 'mine', range: 'urgent', status: 'all', limit: 50 },
      actor(),
      NOW,
    );
    expect(urgentOnly.items.map((x) => x.absence.id)).toEqual([A2]);
    expect(urgentOnly.items[0]?.unread).toBe(true);

    // Фильтр status=active скрывает прочитанный оформленный отпуск, оставляя planned и отказ.
    const activeOnly = await service.list(
      { tab: 'mine', range: 'all', status: 'active', limit: 50 },
      actor(),
      NOW,
    );
    expect(activeOnly.items.map((x) => x.absence.id)).toEqual([A2, A1]);
  });

  it('markSeen: берёт lockUser, батчует по (status, tier) и эмитит COUNTERS_CHANGED с reason=seen', async () => {
    requestsRepo.findOwnedByIds.mockResolvedValue([
      baseRecord({
        id: A1,
        userId: HR,
        status: 'rejected',
        startDate: '2026-12-20',
        employeeSeenTier: null,
      }),
    ]);

    await service.markSeen({ ids: [A1] }, actor(), NOW);

    expect(absences.lockUser).toHaveBeenCalledWith({}, HR);
    expect(requestsRepo.markEmployeeSeenBatch).toHaveBeenCalledWith(
      [A1],
      HR,
      'rejected',
      'rejected',
      NOW,
      {},
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      {},
      ABSENCE_EVENTS.COUNTERS_CHANGED,
      { audience: [HR], reason: 'seen' },
      { actorId: HR, aggregateType: 'absence', aggregateId: HR },
    );
  });

  it('markSeen({ all: true }): при 0 обновлённых записей событие не эмитит', async () => {
    requestsRepo.findMineForCounters.mockResolvedValue([
      baseRecord({ id: A1, userId: HR, status: 'confirmed', employeeSeenTier: 'confirmed' }),
    ]);

    await service.markSeen({ all: true }, actor(), NOW);

    expect(requestsRepo.markEmployeeSeenBatch).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();
  });
});
