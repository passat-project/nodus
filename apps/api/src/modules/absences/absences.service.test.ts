import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ABSENCE_EVENTS, DEFAULT_ABSENCE_SETTINGS, ErrorCode, Permission } from '@nodus/contracts';

import type { AbsenceScope } from './absence-access.service.js';
import type { AbsenceRecord } from './absences.repository.js';
import { AbsencesService } from './absences.service.js';

const ME = '00000000-0000-4000-8000-000000000001';
const ANNA = '00000000-0000-4000-8000-000000000002';
const SUB = '00000000-0000-4000-8000-000000000003';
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

describe('AbsencesService (#1097)', () => {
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

  describe('create', () => {
    it('своё отсутствие без права согласования: статус по умолчанию planned и событие без причины', async () => {
      repo.create.mockResolvedValue(record({ status: 'planned' }));

      const result = await service.create({ ...body, comment: '' }, ACTOR);

      expect(history.append).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'create', actorId: ME, userId: ME }),
        {},
      );
      expect(repo.lockUser).toHaveBeenCalledWith({}, ME);
      expect(repo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: ME,
          type: 'vacation',
          status: 'planned',
          startDate: '2026-12-01',
          endDate: '2026-12-14',
          comment: null,
          substituteId: null,
          createdById: ME,
          reminderSentAt: null,
          dueReminderSentAt: null,
        }),
        {},
      );
      expect(eventBus.emit).toHaveBeenCalledWith(
        {},
        ABSENCE_EVENTS.CREATED,
        { absenceId: ID, userId: ME },
        { actorId: ME, aggregateType: 'absence', aggregateId: ID },
      );
      expect(result).toMatchObject({ id: ID, adjusted: [] });
    });

    it('чужое без права — FORBIDDEN; подчинённому руководитель добавляет', async () => {
      await expect(service.create({ ...body, userId: ANNA }, ACTOR)).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
      });
      expect(repo.create).not.toHaveBeenCalled();

      access.scopeOf.mockResolvedValue(scope({ subordinateIds: new Set([ANNA]) }));
      repo.create.mockResolvedValue(record({ userId: ANNA }));
      await service.create({ ...body, userId: ANNA }, ACTOR);
      expect(repo.create).toHaveBeenCalledTimes(1);
    });

    it('прогул себе — ABSENCE_TYPE_NOT_ALLOWED; отдел кадров ставит', async () => {
      const truancy = { ...body, type: 'absenteeism' } as const;
      await expect(service.create(truancy, ACTOR)).rejects.toMatchObject({
        code: ErrorCode.ABSENCE_TYPE_NOT_ALLOWED,
        details: { type: 'absenteeism' },
      });

      access.scopeOf.mockResolvedValue(scope({ all: true }));
      repo.create.mockResolvedValue(record({ userId: ANNA, type: 'absenteeism' }));
      await service.create({ ...truancy, userId: ANNA }, ACTOR);
      expect(repo.create).toHaveBeenCalledTimes(1);
    });

    it('уволенный сотрудник, уволенный заместитель и «сам себе заместитель» отклоняются', async () => {
      profiles.filterActiveUserIds.mockResolvedValue([]);
      await expect(service.create(body, ACTOR)).rejects.toMatchObject({
        code: ErrorCode.ABSENCE_EMPLOYEE_INVALID,
        details: { field: 'userId', reason: 'inactive' },
      });

      profiles.filterActiveUserIds.mockResolvedValue([ME]);
      await expect(service.create({ ...body, substituteId: SUB }, ACTOR)).rejects.toMatchObject({
        details: { field: 'substituteId', reason: 'inactive' },
      });

      await expect(service.create({ ...body, substituteId: ME }, ACTOR)).rejects.toMatchObject({
        details: { field: 'substituteId', reason: 'same_as_user' },
      });
      expect(repo.create).not.toHaveBeenCalled();
    });

    it('второй открытый период — ABSENCE_OPEN_ENDED_CONFLICT (и при гонке P2002)', async () => {
      const sick = { ...body, type: 'sick', endDate: null } as const;
      repo.findOpenEnded.mockResolvedValue(record({ id: VAC, type: 'sick', endDate: null }));
      await expect(service.create(sick, ACTOR)).rejects.toMatchObject({
        code: ErrorCode.ABSENCE_OPEN_ENDED_CONFLICT,
        details: { absenceId: VAC },
      });

      repo.findOpenEnded
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(record({ id: VAC, type: 'sick', endDate: null }));
      repo.create.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }));
      await expect(service.create(sick, ACTOR)).rejects.toMatchObject({
        code: ErrorCode.ABSENCE_OPEN_ENDED_CONFLICT,
      });
    });

    it('больничный поверх отпуска с продлением: отпуск сдвинут в той же транзакции', async () => {
      access.scopeOf.mockResolvedValue(scope({ all: true }));
      const sick = record({ type: 'sick', startDate: '2026-12-05', endDate: '2026-12-07' });
      const vacation = record({ id: VAC });
      repo.create.mockResolvedValue(sick);
      repo.findWindow.mockResolvedValue([vacation]);
      repo.update.mockResolvedValue({ ...vacation, endDate: '2026-12-17' });

      const result = await service.create(
        {
          ...body,
          type: 'sick',
          startDate: '2026-12-05',
          endDate: '2026-12-07',
          vacationAdjust: 'extend',
        },
        ACTOR,
      );

      expect(repo.findWindow).toHaveBeenCalledWith(
        '2026-12-05',
        '2026-12-07',
        { userId: ME, type: 'vacation', status: 'confirmed' },
        {},
      );
      expect(repo.update).toHaveBeenCalledWith(VAC, { endDate: '2026-12-17' }, {});
      // Причина (создание больничного) эмитится раньше следствия (сдвига отпуска).
      expect(eventBus.emit.mock.calls.map((call) => call[1])).toEqual([
        ABSENCE_EVENTS.CREATED,
        ABSENCE_EVENTS.UPDATED,
      ]);
      expect(result.adjusted).toEqual([{ id: VAC, endDate: '2026-12-17' }]);
    });
  });

  describe('update', () => {
    it('несуществующая запись — NOT_FOUND; чужая без права — FORBIDDEN', async () => {
      repo.findById.mockResolvedValue(null);
      await expect(service.update(ID, { endDate: '2026-12-20' }, ACTOR)).rejects.toMatchObject({
        code: ErrorCode.NOT_FOUND,
      });

      repo.findById.mockResolvedValue(record({ userId: ANNA, createdById: ANNA }));
      await expect(service.update(ID, { endDate: '2026-12-20' }, ACTOR)).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
      });
      expect(repo.update).not.toHaveBeenCalled();
    });

    it('правка без изменений не пишет в БД, не шлёт событие и вызывает onNoop', async () => {
      const onNoop = vi.fn();
      repo.findById.mockResolvedValue(record({ status: 'planned' }));
      await service.update(ID, { endDate: '2026-12-14', comment: '' }, ACTOR, { onNoop });
      expect(txRunner.run).not.toHaveBeenCalled();
      expect(repo.update).not.toHaveBeenCalled();
      expect(eventBus.emit).not.toHaveBeenCalled();
      expect(onNoop).toHaveBeenCalledTimes(1);
    });

    it('итоговый период против правил причины — ABSENCE_PERIOD_INVALID', async () => {
      repo.findById.mockResolvedValue(record({ status: 'planned' }));
      await expect(service.update(ID, { endDate: '2026-11-01' }, ACTOR)).rejects.toMatchObject({
        code: ErrorCode.ABSENCE_PERIOD_INVALID,
        details: { reason: 'end_before_start' },
      });
      // Отпуск нельзя сделать «бессрочным»: открытый период — только больничный.
      await expect(service.update(ID, { endDate: null }, ACTOR)).rejects.toMatchObject({
        details: { reason: 'open_end_not_allowed' },
      });
    });

    it('сменить причину на «Прогул» сотрудник не может', async () => {
      repo.findById.mockResolvedValue(record({ status: 'planned' }));
      await expect(service.update(ID, { type: 'absenteeism' }, ACTOR)).rejects.toMatchObject({
        code: ErrorCode.ABSENCE_TYPE_NOT_ALLOWED,
      });
    });

    it('успех: пишутся только изменённые поля, событие absence.updated', async () => {
      repo.findById.mockResolvedValue(record({ status: 'planned' }));
      repo.update.mockResolvedValue(record({ status: 'planned', endDate: '2026-12-20' }));

      const result = await service.update(
        ID,
        { startDate: '2026-12-01', endDate: '2026-12-20' },
        ACTOR,
      );

      expect(repo.lockUser).toHaveBeenCalledWith({}, ME);
      expect(repo.update).toHaveBeenCalledWith(ID, { endDate: '2026-12-20' }, {});
      expect(eventBus.emit).toHaveBeenCalledWith(
        {},
        ABSENCE_EVENTS.UPDATED,
        { absenceId: ID, userId: ME },
        { actorId: ME, aggregateType: 'absence', aggregateId: ID },
      );
      expect(result).toMatchObject({ id: ID, endDate: '2026-12-20' });
    });

    it('новый заместитель проверяется; больничный без даты при уже открытом — конфликт', async () => {
      repo.findById.mockResolvedValue(record({ status: 'planned' }));
      profiles.filterActiveUserIds.mockResolvedValue([]);
      await expect(service.update(ID, { substituteId: SUB }, ACTOR)).rejects.toMatchObject({
        code: ErrorCode.ABSENCE_EMPLOYEE_INVALID,
        details: { field: 'substituteId', reason: 'inactive' },
      });

      repo.findById.mockResolvedValue(record({ status: 'planned', type: 'sick' }));
      repo.findOpenEnded.mockResolvedValue(record({ id: VAC, type: 'sick', endDate: null }));
      await expect(service.update(ID, { endDate: null }, ACTOR)).rejects.toMatchObject({
        code: ErrorCode.ABSENCE_OPEN_ENDED_CONFLICT,
        details: { absenceId: VAC },
      });
    });

    it('перевод planned -> confirmed для уволенного сотрудника отклонён 422 ABSENCE_EMPLOYEE_INVALID (#1485)', async () => {
      access.scopeOf.mockResolvedValue({
        actorId: ME,
        all: true,
        subordinateIds: new Set(),
        canApprove: true,
      });
      repo.findById.mockResolvedValue(record({ userId: ANNA, status: 'planned' }));
      profiles.filterActiveUserIds.mockResolvedValue([]);
      await expect(service.update(ID, { status: 'confirmed' }, ACTOR)).rejects.toMatchObject({
        code: ErrorCode.ABSENCE_EMPLOYEE_INVALID,
        details: { field: 'userId', reason: 'inactive' },
      });
      expect(repo.update).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    it('несуществующая — NOT_FOUND; чужая без права — FORBIDDEN', async () => {
      repo.findById.mockResolvedValue(null);
      await expect(service.remove(ID, ACTOR)).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });

      repo.findById.mockResolvedValue(record({ userId: ANNA, createdById: ANNA }));
      await expect(service.remove(ID, ACTOR)).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
      expect(repo.delete).not.toHaveBeenCalled();
    });
  });
});
