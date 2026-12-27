/* eslint-disable nodus-internal/max-lines-warn -- полный набор юнит-сценариев редактирования и журнала записей времени (#1374, #1714) */
import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission, TASK_EVENTS, type AuthUser } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { TimeEntryEditService } from './time-entry-edit.service.js';
import {
  assertWorkDateNotInFuture,
  collectEditedEntryIds,
  computeTimeEntryChanges,
  mapTimeEventsToHistory,
} from './time-history.js';

const USER_ID = '00000000-0000-4000-8000-000000000001';
const ADMIN_ID = '00000000-0000-4000-8000-000000000002';
const OTHER_ID = '00000000-0000-4000-8000-000000000003';
const TASK_ID = '00000000-0000-4000-8000-000000000010';
const ENTRY_ID = '00000000-0000-4000-8000-000000000099';
const EVENT_ID_1 = '00000000-0000-4000-8000-000000000101';
const EVENT_ID_2 = '00000000-0000-4000-8000-000000000102';

const makeUser = (id: string, permissions: string[] = []): AuthUser => ({
  id,
  email: `${id}@example.com`,
  displayName: 'Сотрудник',
  permissions: permissions as AuthUser['permissions'],
});

const makeEntry = (overrides: Record<string, unknown> = {}) => ({
  id: ENTRY_ID,
  taskId: TASK_ID,
  projectId: null,
  userId: USER_ID,
  minutes: 90,
  date: new Date('2026-12-08T00:00:00Z'),
  method: 'manual',
  startedAt: null,
  endedAt: null,
  pausedAt: null,
  accumulatedSeconds: 0,
  comment: 'Исходный комментарий',
  createdAt: new Date('2026-12-08T10:00:00Z'),
  ...overrides,
});

function setup() {
  const tx = {};
  const txRunner = {
    run: vi.fn((fn: (t: unknown) => Promise<unknown>) => fn(tx)),
    runRetryable: vi.fn((fn: (t: unknown) => Promise<unknown>) => fn(tx)),
  };
  const eventBus = { emit: vi.fn().mockResolvedValue(undefined) };
  const taskRow = {
    id: TASK_ID,
    number: 42,
    title: 'Задача',
    projectId: null,
    systemState: 'in_progress',
    confidential: false,
    deletedAt: null,
    creatorId: USER_ID,
    assigneeId: USER_ID,
    participants: [],
  };
  const query = {
    visibleRow: vi.fn().mockResolvedValue(taskRow),
    viewer: vi.fn().mockResolvedValue({
      id: USER_ID,
      permissions: [],
      subordinateIds: [],
      visibleProjectIds: [],
      hiddenProjectIds: [],
    }),
  };
  const tasks = {
    findOne: vi.fn().mockResolvedValue(taskRow),
  };
  const repo = {
    lockTask: vi.fn().mockResolvedValue(undefined),
    findById: vi.fn(),
    findByIdInTx: vi.fn(),
    update: vi.fn(),
    recalcSpentMinutes: vi.fn().mockResolvedValue({
      id: TASK_ID,
      number: 42,
      spentMinutes: 120,
      creatorId: USER_ID,
      assigneeId: USER_ID,
      participants: [],
    }),
    findTimeEventsByTask: vi.fn().mockResolvedValue([]),
    findUpdatedTimeEventsByTask: vi.fn().mockResolvedValue([]),
  };
  const profiles = {
    findRefs: vi.fn(async (ids: string[]) =>
      ids.map((id) => ({ id, displayName: `User ${id.slice(-2)}`, avatarUrl: null })),
    ),
  };
  const service = new TimeEntryEditService(
    txRunner as never,
    eventBus as never,
    query as never,
    repo as never,
    profiles as never,
    undefined,
    tasks as never,
  );
  return { service, repo, eventBus, query, profiles, txRunner, tasks };
}

describe('time-history чистые помощники (#1374)', () => {
  it('assertWorkDateNotInFuture отклоняет дату позже сегодняшнего дня компании (422)', () => {
    const now = new Date('2026-12-10T12:00:00Z');
    expect(() => assertWorkDateNotInFuture('2026-12-10', now)).not.toThrow();
    expect(() => assertWorkDateNotInFuture('2026-12-09', now)).not.toThrow();
    expect(() => assertWorkDateNotInFuture('2026-12-11', now)).toThrow(
      expect.objectContaining({ code: ErrorCode.TASK_TIME_DATE_IN_FUTURE }),
    );
  });

  it('computeTimeEntryChanges вычисляет дифф и нормализует пустой комментарий в null', () => {
    const prev = { minutes: 60, date: new Date('2026-12-08T00:00:00Z'), comment: 'Старый' };
    const diff = computeTimeEntryChanges(prev, {
      minutes: 90,
      date: '2026-12-07',
      comment: '   ',
    });
    expect(diff.changed).toBe(true);
    expect(diff.nextComment).toBeNull();
    expect(diff.changes).toEqual({
      minutes: { from: 60, to: 90 },
      date: { from: '2026-12-08', to: '2026-12-07' },
      comment: { from: 'Старый', to: null },
    });
  });

  it('computeTimeEntryChanges возвращает changed=false при совпадении значений', () => {
    const prev = { minutes: 60, date: new Date('2026-12-08T00:00:00Z'), comment: 'Текст' };
    const diff = computeTimeEntryChanges(prev, { minutes: 60, comment: '  Текст  ' });
    expect(diff.changed).toBe(false);
    expect(diff.changes).toEqual({});
  });

  it('mapTimeEventsToHistory различает created, updated, deleted и фильтрует по entryId', () => {
    const refs = new Map([
      [USER_ID, { id: USER_ID, displayName: 'Иванов', avatarUrl: null }],
      [ADMIN_ID, { id: ADMIN_ID, displayName: 'Админ', avatarUrl: null }],
    ]);
    const events = [
      {
        id: EVENT_ID_2,
        type: TASK_EVENTS.TIME_UPDATED,
        actorId: ADMIN_ID,
        payload: {
          entryId: ENTRY_ID,
          userId: ADMIN_ID,
          entryUserId: USER_ID,
          minutes: -30,
          changes: { minutes: { from: 120, to: 90 } },
        },
        createdAt: new Date('2026-12-10T11:00:00Z'),
      },
      {
        id: EVENT_ID_1,
        type: TASK_EVENTS.TIME_LOGGED,
        actorId: USER_ID,
        payload: {
          entryId: ENTRY_ID,
          userId: USER_ID,
          minutes: 120,
          entryMinutes: 120,
          date: '2026-12-10',
          method: 'timer',
        },
        createdAt: new Date('2026-12-10T10:00:00Z'),
      },
    ];
    expect(collectEditedEntryIds([events[0]!]).has(ENTRY_ID)).toBe(true);
    const items = mapTimeEventsToHistory(events, refs, ENTRY_ID);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      kind: 'updated',
      actor: { displayName: 'Админ' },
      entryAuthor: { displayName: 'Иванов' },
      changes: { minutes: { from: 120, to: 90 } },
    });
    expect(items[1]).toMatchObject({
      kind: 'created',
      minutes: 120,
      method: 'timer',
      date: '2026-12-10',
    });
  });
});

describe('TimeEntryEditService (#1374)', () => {
  it('автор редактирует свою запись: пересчёт spentMinutes и событие task.time_updated', async () => {
    const { service, repo, eventBus } = setup();
    const row = makeEntry();
    repo.findById.mockResolvedValue(row);
    repo.findByIdInTx.mockResolvedValue(row);
    repo.update.mockResolvedValue({
      ...row,
      minutes: 120,
      date: new Date('2026-12-07T00:00:00Z'),
      comment: 'Новый',
    });

    const result = await service.update(makeUser(USER_ID), ENTRY_ID, {
      minutes: 120,
      date: '2026-12-07',
      comment: 'Новый',
    });

    expect(result.changed).toBe(true);
    expect(result.entry.minutes).toBe(120);
    expect(result.entry.date).toBe('2026-12-07');
    expect(result.entry.edited).toBe(true);
    expect(repo.recalcSpentMinutes).toHaveBeenCalledWith(expect.anything(), TASK_ID);
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      TASK_EVENTS.TIME_UPDATED,
      expect.objectContaining({
        entryId: ENTRY_ID,
        minutes: 30,
        changes: {
          minutes: { from: 90, to: 120 },
          date: { from: '2026-12-08', to: '2026-12-07' },
          comment: { from: 'Исходный комментарий', to: 'Новый' },
        },
      }),
      expect.objectContaining({ actorId: USER_ID, aggregateId: TASK_ID }),
    );
  });

  it('админ с task.manage_any может редактировать чужую запись', async () => {
    const { service, repo } = setup();
    const row = makeEntry();
    repo.findById.mockResolvedValue(row);
    repo.findByIdInTx.mockResolvedValue(row);
    repo.update.mockResolvedValue({ ...row, minutes: 60 });

    const result = await service.update(
      makeUser(ADMIN_ID, [Permission.TASK_MANAGE_ANY]),
      ENTRY_ID,
      { minutes: 60 },
    );
    expect(result.changed).toBe(true);
    expect(result.entry.minutes).toBe(60);
  });

  it('другой сотрудник без task.manage_any получает 403', async () => {
    const { service, repo } = setup();
    repo.findById.mockResolvedValue(makeEntry());

    await expect(
      service.update(makeUser(OTHER_ID), ENTRY_ID, { minutes: 60 }),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
  });

  it('открытый таймер редактировать нельзя (409 Conflict)', async () => {
    const { service, repo } = setup();
    repo.findById.mockResolvedValue(makeEntry({ method: 'timer', endedAt: null }));

    await expect(
      service.update(makeUser(USER_ID), ENTRY_ID, { minutes: 60 }),
    ).rejects.toMatchObject({ code: ErrorCode.CONFLICT });
  });

  it('будущая дата при редактировании отклоняется с 422 TASK_TIME_DATE_IN_FUTURE', async () => {
    const { service, repo } = setup();
    repo.findById.mockResolvedValue(makeEntry());

    await expect(
      service.update(makeUser(USER_ID), ENTRY_ID, { date: '2099-01-01' }),
    ).rejects.toMatchObject({ code: ErrorCode.TASK_TIME_DATE_IN_FUTURE });
  });

  it('при неизменившихся полях возвращает changed=false без записи и события', async () => {
    const { service, repo, eventBus } = setup();
    const row = makeEntry();
    repo.findById.mockResolvedValue(row);
    repo.findByIdInTx.mockResolvedValue(row);

    const result = await service.update(makeUser(USER_ID), ENTRY_ID, { minutes: 90 });
    expect(result.changed).toBe(false);
    expect(repo.lockTask).toHaveBeenCalledWith(expect.anything(), TASK_ID);
    expect(repo.update).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();
    expect(repo.findUpdatedTimeEventsByTask).toHaveBeenCalledWith(TASK_ID, [ENTRY_ID]);
  });

  it('унифицирует 404 при невидимой задаче, не раскрывая существование чужой записи', async () => {
    const { service, repo, query } = setup();
    repo.findById.mockResolvedValue(makeEntry());
    query.visibleRow.mockRejectedValue(DomainException.notFound('Task not found'));

    await expect(
      service.update(makeUser(OTHER_ID), ENTRY_ID, { minutes: 60 }),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND, message: 'Time entry not found' });
  });

  it('при конкурентной правке считает diff строго от свежего current под FOR UPDATE', async () => {
    const { service, repo, eventBus } = setup();
    const stale = makeEntry({ minutes: 90, comment: 'Старый' });
    const fresh = makeEntry({ minutes: 120, comment: 'Старый' });
    repo.findById.mockResolvedValue(stale);
    repo.findByIdInTx.mockResolvedValue(fresh);
    repo.update.mockResolvedValue({ ...fresh, comment: 'Новый' });

    const result = await service.update(makeUser(USER_ID), ENTRY_ID, { comment: 'Новый' });
    expect(result.changed).toBe(true);
    expect(repo.lockTask).toHaveBeenCalledWith(expect.anything(), TASK_ID);
    // Минуты сохраняются из fresh (120), а не откатываются к stale (90).
    expect(repo.update).toHaveBeenCalledWith(
      expect.anything(),
      ENTRY_ID,
      expect.objectContaining({ minutes: 120, comment: 'Новый' }),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      TASK_EVENTS.TIME_UPDATED,
      expect.objectContaining({
        minutes: 0,
        changes: { comment: { from: 'Старый', to: 'Новый' } },
      }),
      expect.anything(),
    );
  });

  it('history проверяет видимость задачи, пробрасывает entryId в БД и возвращает журнал событий', async () => {
    const { service, repo, query } = setup();
    repo.findTimeEventsByTask.mockResolvedValue([
      {
        id: EVENT_ID_1,
        type: TASK_EVENTS.TIME_LOGGED,
        actorId: USER_ID,
        payload: { entryId: ENTRY_ID, userId: USER_ID, minutes: -45, deleted: true },
        createdAt: new Date('2026-12-09T15:00:00Z'),
      },
    ]);

    const items = await service.history(makeUser(USER_ID), TASK_ID, ENTRY_ID);
    expect(query.visibleRow).toHaveBeenCalledWith(
      expect.objectContaining({ id: USER_ID }),
      TASK_ID,
    );
    expect(repo.findTimeEventsByTask).toHaveBeenCalledWith(TASK_ID, ENTRY_ID);
    expect(items).toHaveLength(1);
    expect(items[0]?.kind).toBe('deleted');
    expect(items[0]?.minutes).toBe(45);
  });

  it('update использует runRetryable и при скрытии/удалении задачи в tx бросает единый 404 (W3-22)', async () => {
    const { service, repo, tasks, txRunner } = setup();
    const row = makeEntry();
    repo.findById.mockResolvedValue(row);
    repo.findByIdInTx.mockResolvedValue(row);
    tasks.findOne.mockResolvedValue(null);

    await expect(
      service.update(makeUser(USER_ID), ENTRY_ID, { minutes: 120 }),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND, message: 'Time entry not found' });
    expect(txRunner.runRetryable).toHaveBeenCalledTimes(1);
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('W3-09-5: администратор (task.manage_any) может остановить и отредактировать зависший таймер деактивированного сотрудника (#1918)', async () => {
    const { service, repo, profiles, eventBus } = setup();
    const running = makeEntry({
      method: 'timer',
      startedAt: new Date('2026-12-10T09:00:00Z'),
      endedAt: null,
      minutes: 0,
    });
    repo.findById.mockResolvedValue(running);
    repo.findByIdInTx.mockResolvedValue(running);
    (repo as Record<string, unknown>).lockUserTimer = vi.fn().mockResolvedValue(undefined);
    (repo as Record<string, unknown>).closeTimer = vi.fn().mockResolvedValue(true);
    repo.update.mockResolvedValue({ ...running, endedAt: new Date(), minutes: 45 });
    (profiles as Record<string, unknown>).filterActiveUserIds = vi.fn().mockResolvedValue([]);

    const admin = makeUser(OTHER_ID, [Permission.TASK_MANAGE_ANY]);
    const res = await service.update(admin, ENTRY_ID, { minutes: 45 });
    expect(res.changed).toBe(true);
    expect((repo as Record<string, unknown>).closeTimer).toHaveBeenCalled();
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      TASK_EVENTS.TIMER_STOPPED,
      expect.objectContaining({ userId: USER_ID, entryId: ENTRY_ID, hidden: true }),
      expect.anything(),
    );

    // Если автор активен — даже администратор получает 409 CONFLICT.
    (profiles as Record<string, unknown>).filterActiveUserIds = vi
      .fn()
      .mockResolvedValue([USER_ID]);
    await expect(service.update(admin, ENTRY_ID, { minutes: 45 })).rejects.toMatchObject({
      code: ErrorCode.CONFLICT,
    });
  });
});
