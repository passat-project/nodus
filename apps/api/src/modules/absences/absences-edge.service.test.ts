import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ABSENCE_EVENTS, DEFAULT_ABSENCE_SETTINGS, ErrorCode, Permission } from '@nodus/contracts';

import type { AbsenceScope } from './absence-access.service.js';
import type { AbsenceRecord } from './absences.repository.js';
import { AbsencesService } from './absences.service.js';

const ME = '00000000-0000-4000-8000-000000000001';
const ANNA = '00000000-0000-4000-8000-000000000002';
const ID = '00000000-0000-4000-8000-0000000000a1';
const VAC = '00000000-0000-4000-8000-0000000000a2';

const ACTOR = {
  id: ME,
  email: 'me@example.test',
  displayName: 'Тест Тест',
  permissions: [Permission.DIRECTORY_READ] as string[],
};

const record = (patch: Partial<AbsenceRecord> = {}): AbsenceRecord => ({
  id: ID,
  userId: ME,
  type: 'vacation',
  status: 'confirmed',
  startDate: '2026-12-01',
  endDate: '2026-12-14',
  startTime: null,
  endTime: null,
  comment: null,
  substituteId: null,
  createdById: ME,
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
  actorId: ME,
  all: false,
  subordinateIds: new Set(),
  ...patch,
});

/** Граничные сценарии AbsencesService (#1171): частичное время, TOCTOU под локом и порядок событий. */
describe('AbsencesService: время, TOCTOU и порядок событий (#1171)', () => {
  const repo = {
    findById: vi.fn(),
    findWindow: vi.fn(),
    findOpenEnded: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    lockUser: vi.fn(),
  };
  const queries = { toDtos: vi.fn() };
  const access = { scopeOf: vi.fn(), resolveApproverRecipients: vi.fn() };
  const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
  const eventBus = { emit: vi.fn() };
  const profiles = { filterActiveUserIds: vi.fn() };
  const history = { append: vi.fn() };
  const settingsService = { get: vi.fn() };
  let service: AbsencesService;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-01T09:00:00.000Z'));
    history.append.mockResolvedValue(undefined);
    access.scopeOf.mockResolvedValue(scope());
    access.resolveApproverRecipients.mockResolvedValue([]);
    settingsService.get.mockResolvedValue({ ...DEFAULT_ABSENCE_SETTINGS, updatedAt: null });
    repo.findOpenEnded.mockResolvedValue(null);
    repo.findWindow.mockResolvedValue([]);
    profiles.filterActiveUserIds.mockImplementation(async (ids: string[]) => ids);
    queries.toDtos.mockImplementation(async (records: AbsenceRecord[]) =>
      records.map((item) => ({ id: item.id, endDate: item.endDate })),
    );
    service = new AbsencesService(
      repo as never,
      history as never,
      queries as never,
      access as never,
      txRunner as never,
      eventBus as never,
      profiles as never,
      settingsService as never,
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const body = {
    userId: ME,
    type: 'vacation',
    startDate: '2026-12-01',
    endDate: '2026-12-14',
  } as const;

  it('продление однодневного отпуска с временем сбрасывает startTime/endTime и соблюдает порядок событий', async () => {
    access.scopeOf.mockResolvedValue(scope({ all: true }));
    const sick = record({ type: 'sick', startDate: '2026-12-05', endDate: '2026-12-06' });
    const vacation = record({
      id: VAC,
      startDate: '2026-12-05',
      endDate: '2026-12-05',
      startTime: '09:00',
      endTime: '13:00',
    });
    repo.create.mockResolvedValue(sick);
    repo.findWindow.mockResolvedValue([vacation]);
    repo.update.mockResolvedValue({
      ...vacation,
      endDate: '2026-12-07',
      startTime: null,
      endTime: null,
    });

    await service.create(
      {
        ...body,
        type: 'sick',
        startDate: '2026-12-05',
        endDate: '2026-12-06',
        vacationAdjust: 'extend',
      },
      ACTOR,
    );

    expect(repo.update).toHaveBeenCalledWith(
      VAC,
      { endDate: '2026-12-07', startTime: null, endTime: null },
      {},
    );
    expect(eventBus.emit.mock.calls.map((call) => call[1])).toEqual([
      ABSENCE_EVENTS.CREATED,
      ABSENCE_EVENTS.UPDATED,
    ]);
  });

  it('невалидное время частичного дня при создании и растяжении отклоняется ABSENCE_PERIOD_INVALID', async () => {
    await expect(
      service.create({ ...body, startTime: '15:00', endTime: '17:00' }, ACTOR),
    ).rejects.toMatchObject({
      code: ErrorCode.ABSENCE_PERIOD_INVALID,
      details: { reason: 'time_multi_day' },
    });
    expect(repo.create).not.toHaveBeenCalled();

    repo.findById.mockResolvedValue(
      record({
        status: 'planned',
        startDate: '2026-12-10',
        endDate: '2026-12-10',
        startTime: '15:00',
        endTime: '17:00',
      }),
    );
    await expect(service.update(ID, { endDate: '2026-12-12' }, ACTOR)).rejects.toMatchObject({
      code: ErrorCode.ABSENCE_PERIOD_INVALID,
      details: { reason: 'time_multi_day' },
    });
  });

  it('TOCTOU в update: запись удалена до лока — 404; изменилась под локом — перепроверяется по fresh', async () => {
    repo.findById.mockResolvedValueOnce(record({ status: 'planned' })).mockResolvedValueOnce(null);
    await expect(service.update(ID, { endDate: '2026-12-20' }, ACTOR)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });

    repo.findById
      .mockResolvedValueOnce(
        record({ status: 'planned', startDate: '2026-12-01', endDate: '2026-12-14' }),
      )
      .mockResolvedValueOnce(
        record({ status: 'planned', startDate: '2026-12-25', endDate: '2026-12-30' }),
      );
    await expect(service.update(ID, { endDate: '2026-12-20' }, ACTOR)).rejects.toMatchObject({
      code: ErrorCode.ABSENCE_PERIOD_INVALID,
      details: { reason: 'end_before_start' },
    });
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('TOCTOU в remove: смена типа на закрытый под локом — FORBIDDEN, параллельное удаление — NOT_FOUND', async () => {
    repo.findById
      .mockResolvedValueOnce(record({ status: 'planned' }))
      .mockResolvedValueOnce(record({ status: 'planned', type: 'absenteeism' }));
    await expect(service.remove(ID, ACTOR)).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    expect(repo.delete).not.toHaveBeenCalled();

    repo.findById.mockResolvedValueOnce(record({ status: 'planned' })).mockResolvedValueOnce(null);
    await expect(service.remove(ID, ACTOR)).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });

  it('remove: запись удалена под локом и эмитит absence.deleted', async () => {
    repo.findById.mockResolvedValue(record({ status: 'planned' }));
    await service.remove(ID, ACTOR);
    expect(repo.lockUser).toHaveBeenCalledWith({}, ME);
    expect(repo.delete).toHaveBeenCalledWith(ID, {});
    expect(eventBus.emit).toHaveBeenCalledWith(
      {},
      ABSENCE_EVENTS.DELETED,
      { absenceId: ID, userId: ME },
      { actorId: ME, aggregateType: 'absence', aggregateId: ID },
    );
  });

  it('срочная planned-заявка выставляет обе метки и эмитит ABSENCE_EVENTS.REQUESTED_URGENT', async () => {
    const now = new Date('2026-11-01T09:00:00.000Z');
    access.resolveApproverRecipients.mockResolvedValue([ANNA]);
    repo.create.mockResolvedValue(
      record({ status: 'planned', startDate: '2026-11-02', endDate: '2026-11-03' }),
    );

    await service.create({ ...body, startDate: '2026-11-02', endDate: '2026-11-03' }, ACTOR);

    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'planned', reminderSentAt: now, dueReminderSentAt: now }),
      {},
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      {},
      ABSENCE_EVENTS.REQUESTED_URGENT,
      {
        absenceId: ID,
        userId: ME,
        type: 'vacation',
        startDate: '2026-11-02',
        endDate: '2026-11-03',
        recipientIds: [ANNA],
      },
      { actorId: ME, aggregateType: 'absence', aggregateId: ID },
    );
  });

  it('сдвиг даты planned-заявки в срочный порог сбрасывает просмотр и эмитит REQUESTED_URGENT', async () => {
    const now = new Date('2026-11-01T09:00:00.000Z');
    access.resolveApproverRecipients.mockResolvedValue([ANNA]);
    repo.findById.mockResolvedValue(
      record({ status: 'planned', employeeSeenTier: 'planned_normal' }),
    );
    repo.update.mockResolvedValue(
      record({ status: 'planned', startDate: '2026-11-02', endDate: '2026-11-05' }),
    );

    await service.update(ID, { startDate: '2026-11-02', endDate: '2026-11-05' }, ACTOR);

    expect(repo.update).toHaveBeenCalledWith(
      ID,
      {
        startDate: '2026-11-02',
        endDate: '2026-11-05',
        reminderSentAt: now,
        dueReminderSentAt: now,
        employeeSeenAt: null,
        employeeSeenTier: null,
      },
      {},
    );
    expect(eventBus.emit.mock.calls.map((c) => c[1])).toEqual([
      ABSENCE_EVENTS.UPDATED,
      ABSENCE_EVENTS.REQUESTED_URGENT,
    ]);
  });

  it('явный status=confirmed и перевод planned -> confirmed без права — ABSENCE_APPROVAL_REQUIRED', async () => {
    await expect(service.create({ ...body, status: 'confirmed' }, ACTOR)).rejects.toMatchObject({
      code: ErrorCode.ABSENCE_APPROVAL_REQUIRED,
    });
    repo.findById.mockResolvedValue(record({ status: 'planned' }));
    await expect(service.update(ID, { status: 'confirmed' }, ACTOR)).rejects.toMatchObject({
      code: ErrorCode.ABSENCE_APPROVAL_REQUIRED,
    });
  });

  it('PATCH planned -> confirmed non-restricted требует absence.approve, пишет action=approve и шлёт APPROVED (W9-09)', async () => {
    // Держатель absence.manage без absence.approve не может согласовать плановую заявку через PATCH.
    access.scopeOf.mockResolvedValue(scope({ all: true, canApprove: false }));
    repo.findById.mockResolvedValue(record({ userId: ANNA, status: 'planned', type: 'vacation' }));
    await expect(service.update(ID, { status: 'confirmed' }, ACTOR)).rejects.toMatchObject({
      code: ErrorCode.ABSENCE_APPROVAL_REQUIRED,
    });

    // С правом absence.approve перевод пишет action='approve' в историю и эмитит APPROVED.
    access.scopeOf.mockResolvedValue(scope({ all: true, canApprove: true }));
    repo.update.mockResolvedValue(record({ userId: ANNA, status: 'confirmed', type: 'vacation' }));
    await service.update(ID, { status: 'confirmed' }, ACTOR);

    expect(history.append).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'approve', absenceId: ID, userId: ANNA }),
      {},
    );
    expect(eventBus.emit.mock.calls.map((c) => c[1])).toEqual([
      ABSENCE_EVENTS.UPDATED,
      ABSENCE_EVENTS.APPROVED,
    ]);
  });

  it('PATCH planned -> confirmed для restricted-причины (absenteeism) ставит autoSeen, action=update и не шлёт APPROVED (W9-09)', async () => {
    const now = new Date('2026-11-01T09:00:00.000Z');
    access.scopeOf.mockResolvedValue(scope({ all: true, canApprove: false }));
    repo.findById.mockResolvedValue(record({ userId: ANNA, status: 'planned', type: 'vacation' }));
    repo.update.mockResolvedValue(
      record({ userId: ANNA, status: 'confirmed', type: 'absenteeism' }),
    );

    await service.update(ID, { type: 'absenteeism', status: 'confirmed' }, ACTOR);

    expect(repo.update).toHaveBeenCalledWith(
      ID,
      expect.objectContaining({
        type: 'absenteeism',
        status: 'confirmed',
        employeeSeenAt: now,
        employeeSeenTier: 'confirmed',
      }),
      {},
    );
    expect(history.append).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'update', absenceId: ID }),
      {},
    );
    expect(eventBus.emit.mock.calls.map((c) => c[1])).toEqual([ABSENCE_EVENTS.UPDATED]);
  });
});
