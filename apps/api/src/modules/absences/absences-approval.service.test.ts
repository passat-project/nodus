import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ABSENCE_EVENTS, ErrorCode, Permission } from '@nodus/contracts';

import type { AbsenceScope } from './absence-access.service.js';
import { AbsencesApprovalService } from './absences-approval.service.js';
import type { AbsenceRecord } from './absences.repository.js';

const HR = '00000000-0000-4000-8000-000000000001';
const ANNA = '00000000-0000-4000-8000-000000000002';
const ID = '00000000-0000-4000-8000-0000000000a1';
const VAC = '00000000-0000-4000-8000-0000000000a2';

const ACTOR = {
  id: HR,
  email: 'hr@example.test',
  displayName: 'Кадровик',
  permissions: [Permission.DIRECTORY_READ, Permission.ABSENCE_MANAGE, Permission.ABSENCE_APPROVE],
};

const record = (patch: Partial<AbsenceRecord> = {}): AbsenceRecord => ({
  id: ID,
  userId: ANNA,
  type: 'vacation',
  status: 'planned',
  startDate: '2026-12-10',
  endDate: '2026-12-20',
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
  createdAt: new Date('2026-11-20T08:00:00.000Z'),
  updatedAt: new Date('2026-11-20T08:00:00.000Z'),
  ...patch,
});

const scope = (patch: Partial<AbsenceScope> = {}): AbsenceScope => ({
  actorId: HR,
  all: true,
  subordinateIds: new Set(),
  canApprove: true,
  ...patch,
});

describe('AbsencesApprovalService (#1485)', () => {
  const absences = {
    findById: vi.fn(),
    findWindow: vi.fn(),
    update: vi.fn(),
    lockUser: vi.fn(),
  };
  const history = { append: vi.fn() };
  const queries = { toDtos: vi.fn() };
  const access = { scopeOf: vi.fn() };
  const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
  const eventBus = { emit: vi.fn() };
  const profiles = { filterActiveUserIds: vi.fn() };
  let service: AbsencesApprovalService;

  beforeEach(() => {
    vi.clearAllMocks();
    history.append.mockResolvedValue(undefined);
    access.scopeOf.mockResolvedValue(scope());
    absences.findWindow.mockResolvedValue([]);
    profiles.filterActiveUserIds.mockImplementation(async (ids: string[]) => ids);
    queries.toDtos.mockImplementation(async (rows: AbsenceRecord[]) =>
      rows.map((r) => ({
        id: r.id,
        status: r.status,
        endDate: r.endDate,
        decisionComment: r.decisionComment,
      })),
    );
    service = new AbsencesApprovalService(
      absences as never,
      history as never,
      queries as never,
      access as never,
      txRunner as never,
      eventBus as never,
      profiles as never,
    );
  });

  it('approve: заявка уволенного сотрудника отклоняется с 422 ABSENCE_EMPLOYEE_INVALID', async () => {
    absences.findById.mockResolvedValue(record());
    profiles.filterActiveUserIds.mockResolvedValue([]);
    await expect(service.approve(ID, {}, ACTOR)).rejects.toMatchObject({
      code: ErrorCode.ABSENCE_EMPLOYEE_INVALID,
    });
    expect(absences.update).not.toHaveBeenCalled();
  });

  it('approve: без записи — 404; без права canApproveAbsence — 403 FORBIDDEN', async () => {
    absences.findById.mockResolvedValue(null);
    await expect(service.approve(ID, {}, ACTOR)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });

    absences.findById.mockResolvedValue(record());
    access.scopeOf.mockResolvedValue(scope({ all: false, canApprove: false }));
    await expect(service.approve(ID, {}, ACTOR)).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });
    expect(absences.update).not.toHaveBeenCalled();
  });

  it('approve: запись не в статусе planned — 409 ABSENCE_STATUS_CONFLICT', async () => {
    absences.findById
      .mockResolvedValueOnce(record())
      .mockResolvedValueOnce(record({ status: 'confirmed' }));
    await expect(service.approve(ID, {}, ACTOR)).rejects.toMatchObject({
      code: ErrorCode.ABSENCE_STATUS_CONFLICT,
      details: { currentStatus: 'confirmed' },
    });
    expect(absences.update).not.toHaveBeenCalled();
  });

  it('approve: открытый больничный + vacationAdjust=extend — 422 ABSENCE_PERIOD_INVALID', async () => {
    absences.findById.mockResolvedValue(record({ type: 'sick', endDate: null }));
    await expect(service.approve(ID, { vacationAdjust: 'extend' }, ACTOR)).rejects.toMatchObject({
      code: ErrorCode.ABSENCE_PERIOD_INVALID,
      details: { reason: 'open_end_not_allowed' },
    });
    expect(absences.update).not.toHaveBeenCalled();
  });

  it('approve: успех — обновляет статус/решение, пишет журнал approve, эмитит UPDATED + APPROVED', async () => {
    const before = record();
    const after = record({ status: 'confirmed', decidedById: HR, decidedAt: new Date() });
    absences.findById.mockResolvedValue(before);
    absences.update.mockResolvedValue(after);

    const res = await service.approve(ID, {}, ACTOR);

    expect(absences.lockUser).toHaveBeenCalledWith({}, ANNA);
    expect(absences.update).toHaveBeenCalledWith(
      ID,
      expect.objectContaining({
        status: 'confirmed',
        decidedById: HR,
        decisionComment: null,
        employeeSeenAt: null,
        employeeSeenTier: null,
      }),
      {},
    );
    expect(history.append).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'approve', actorId: HR, before, after }),
      {},
    );
    expect(eventBus.emit.mock.calls.map((c) => c[1])).toEqual([
      ABSENCE_EVENTS.UPDATED,
      ABSENCE_EVENTS.APPROVED,
    ]);
    expect(res).toMatchObject({ id: ID, status: 'confirmed', adjusted: [] });
  });

  it('approve: больничный со сдвигом отпуска (ст. 171 ТК РБ) сдвигает только confirmed-отпуска', async () => {
    const sickBefore = record({ type: 'sick', startDate: '2026-12-05', endDate: '2026-12-07' });
    const sickAfter = record({
      type: 'sick',
      status: 'confirmed',
      startDate: '2026-12-05',
      endDate: '2026-12-07',
      decidedById: HR,
    });
    const vac = record({
      id: VAC,
      type: 'vacation',
      status: 'confirmed',
      startDate: '2026-12-01',
      endDate: '2026-12-14',
    });
    const vacShifted = { ...vac, endDate: '2026-12-17' };

    absences.findById.mockResolvedValue(sickBefore);
    absences.findWindow.mockResolvedValue([vac]);
    absences.update.mockResolvedValueOnce(sickAfter).mockResolvedValueOnce(vacShifted);

    const res = await service.approve(ID, { vacationAdjust: 'extend' }, ACTOR);

    expect(absences.findWindow).toHaveBeenCalledWith(
      '2026-12-05',
      '2026-12-07',
      { userId: ANNA, type: 'vacation', status: 'confirmed' },
      {},
    );
    expect(absences.update).toHaveBeenNthCalledWith(2, VAC, { endDate: '2026-12-17' }, {});
    expect(res.adjusted).toEqual([expect.objectContaining({ id: VAC, endDate: '2026-12-17' })]);
  });

  it('reject: без права — 403; уже решённая — 409; успех — status=rejected, причина, журнал и REJECTED', async () => {
    absences.findById.mockResolvedValue(record());
    access.scopeOf.mockResolvedValue(scope({ all: false, canApprove: false }));
    await expect(
      service.reject(ID, { comment: 'Производственная необходимость' }, ACTOR),
    ).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });

    access.scopeOf.mockResolvedValue(scope());
    absences.findById
      .mockResolvedValueOnce(record())
      .mockResolvedValueOnce(record({ status: 'rejected' }));
    await expect(service.reject(ID, { comment: 'Дубль' }, ACTOR)).rejects.toMatchObject({
      code: ErrorCode.ABSENCE_STATUS_CONFLICT,
    });

    const before = record();
    const after = record({
      status: 'rejected',
      decisionComment: 'Наложение с проектом',
      decidedById: HR,
    });
    absences.findById.mockResolvedValue(before);
    absences.update.mockResolvedValue(after);

    const res = await service.reject(ID, { comment: 'Наложение с проектом' }, ACTOR);

    expect(absences.update).toHaveBeenCalledWith(
      ID,
      expect.objectContaining({
        status: 'rejected',
        decisionComment: 'Наложение с проектом',
        decidedById: HR,
      }),
      {},
    );
    expect(history.append).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'reject', actorId: HR, before, after }),
      {},
    );
    expect(eventBus.emit).toHaveBeenLastCalledWith(
      {},
      ABSENCE_EVENTS.REJECTED,
      expect.objectContaining({
        absenceId: ID,
        userId: ANNA,
        decisionComment: 'Наложение с проектом',
      }),
      { actorId: HR, aggregateType: 'absence', aggregateId: ID },
    );
    expect(res).toMatchObject({
      id: ID,
      status: 'rejected',
      decisionComment: 'Наложение с проектом',
    });
  });
});
