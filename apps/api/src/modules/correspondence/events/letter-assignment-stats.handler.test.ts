import { describe, expect, it, vi } from 'vitest';
import { DIRECTORY_EVENTS, TASK_EVENTS, type DomainEvent } from '@nodus/contracts';

import { LetterAssignmentStatsHandler } from './letter-assignment-stats.handler.js';
import { LetterHoldersUserDeactivatedHandler } from './letter-holders.handler.js';

const TASK_ID = '10000000-0000-4000-8000-000000000001';
const LETTER_ID = '20000000-0000-4000-8000-000000000001';
const USER_ID = '30000000-0000-4000-8000-000000000001';

const eventOf = <T extends Record<string, unknown>>(type: string, payload: T): DomainEvent<T> =>
  ({
    id: 'e1',
    seq: 1,
    type,
    payload,
    actorId: null,
    createdAt: new Date(),
  }) as unknown as DomainEvent<T>;

describe('LetterAssignmentStatsHandler (#465)', () => {
  it('пересчитывает assignmentsTotal/Closed/SpentMinutes на строке письма по событию задачи', async () => {
    const tx = {};
    const txRunner = { run: vi.fn((fn: (t: unknown) => Promise<void>) => fn(tx)) };
    const letters = {
      lock: vi.fn().mockResolvedValue(undefined),
      findDetailById: vi.fn().mockResolvedValue({
        id: LETTER_ID,
        deletedAt: null,
        assignmentsTotal: 1,
        assignmentsClosed: 0,
        assignmentsSpentMinutes: 0,
      }),
      update: vi.fn().mockResolvedValue(undefined),
    };
    const origins = {
      rootLetterOriginOf: vi.fn().mockResolvedValue(LETTER_ID),
      statsForSource: vi.fn().mockResolvedValue({ total: 2, closed: 1, spentMinutes: 90 }),
    };
    const handler = new LetterAssignmentStatsHandler(
      txRunner as never,
      letters as never,
      origins as never,
    );

    await handler.handle(eventOf(TASK_EVENTS.TIME_LOGGED, { taskId: TASK_ID }));

    expect(letters.update).toHaveBeenCalledWith(tx, LETTER_ID, {
      assignmentsTotal: 2,
      assignmentsClosed: 1,
      assignmentsSpentMinutes: 90,
    });
  });

  it('подписан на task.time_updated и пересчитывает assignmentsSpentMinutes при правке записи (#1374)', async () => {
    expect(LetterAssignmentStatsHandler.eventTypes).toContain(TASK_EVENTS.TIME_UPDATED);
    const tx = {};
    const txRunner = { run: vi.fn((fn: (t: unknown) => Promise<void>) => fn(tx)) };
    const letters = {
      lock: vi.fn().mockResolvedValue(undefined),
      findDetailById: vi.fn().mockResolvedValue({
        id: LETTER_ID,
        deletedAt: null,
        assignmentsTotal: 1,
        assignmentsClosed: 0,
        assignmentsSpentMinutes: 90,
      }),
      update: vi.fn().mockResolvedValue(undefined),
    };
    const origins = {
      rootLetterOriginOf: vi.fn().mockResolvedValue(LETTER_ID),
      statsForSource: vi.fn().mockResolvedValue({ total: 1, closed: 0, spentMinutes: 120 }),
    };
    const handler = new LetterAssignmentStatsHandler(
      txRunner as never,
      letters as never,
      origins as never,
    );

    await handler.handle(eventOf(TASK_EVENTS.TIME_UPDATED, { taskId: TASK_ID }));

    expect(letters.update).toHaveBeenCalledWith(tx, LETTER_ID, {
      assignmentsTotal: 1,
      assignmentsClosed: 0,
      assignmentsSpentMinutes: 120,
    });
  });

  it('не пишет в БД, если задача не относится к письму или агрегаты не изменились', async () => {
    const txRunner = { run: vi.fn((fn: (t: unknown) => Promise<void>) => fn({})) };
    const letters = {
      lock: vi.fn(),
      findDetailById: vi.fn().mockResolvedValue({
        id: LETTER_ID,
        deletedAt: null,
        assignmentsTotal: 1,
        assignmentsClosed: 1,
        assignmentsSpentMinutes: 60,
      }),
      update: vi.fn(),
    };
    const origins = {
      rootLetterOriginOf: vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(LETTER_ID),
      statsForSource: vi.fn().mockResolvedValue({ total: 1, closed: 1, spentMinutes: 60 }),
    };
    const handler = new LetterAssignmentStatsHandler(
      txRunner as never,
      letters as never,
      origins as never,
    );

    await handler.handle(eventOf(TASK_EVENTS.CREATED, { taskId: TASK_ID }));
    expect(txRunner.run).not.toHaveBeenCalled();

    await handler.handle(eventOf(TASK_EVENTS.STAGE_CHANGED, { taskId: TASK_ID }));
    expect(letters.update).not.toHaveBeenCalled();
  });

  it('S4A-17 (A2): при удалении единственного прямого поручения входящего письма «В работе» возвращает письмо на «На резолюции»', async () => {
    const tx = {};
    const txRunner = { run: vi.fn((fn: (t: unknown) => Promise<void>) => fn(tx)) };
    const letters = {
      lock: vi.fn().mockResolvedValue(undefined),
      findDetailById: vi.fn().mockResolvedValue({
        id: LETTER_ID,
        deletedAt: null,
        direction: 'incoming',
        registeredAt: new Date(),
        resolvedAt: new Date(),
        systemState: 'active',
        workflowId: 'wf-1',
        stageId: 'st-in-progress',
        assignmentsTotal: 1,
        assignmentsClosed: 0,
        assignmentsSpentMinutes: 0,
      }),
      update: vi.fn().mockResolvedValue(undefined),
    };
    const origins = {
      rootLetterOriginOf: vi.fn().mockResolvedValue(LETTER_ID),
      originOf: vi.fn().mockResolvedValue({ kind: 'letter', id: LETTER_ID }),
      statsForSource: vi.fn().mockResolvedValue({ total: 0, closed: 0, spentMinutes: 0 }),
    };
    const catalog = {
      liveStages: vi.fn().mockResolvedValue([
        { id: 'st-on-res', code: 'on_resolution', systemState: 'active', outcome: null },
        { id: 'st-in-progress', code: 'in_progress', systemState: 'active', outcome: null },
      ]),
    };
    const press = { cancelForRecord: vi.fn().mockResolvedValue(undefined) };
    const eventBus = { emit: vi.fn().mockResolvedValue(undefined) };
    const audience = { routingFor: vi.fn().mockResolvedValue({ audience: [USER_ID] }) };

    const handler = new LetterAssignmentStatsHandler(
      txRunner as never,
      letters as never,
      origins as never,
      catalog as never,
      press as never,
      eventBus as never,
      audience as never,
    );

    await handler.handle(eventOf(TASK_EVENTS.DELETED, { taskId: TASK_ID }));

    expect(letters.update).toHaveBeenCalledWith(tx, LETTER_ID, {
      assignmentsTotal: 0,
      assignmentsClosed: 0,
      assignmentsSpentMinutes: 0,
      stageId: 'st-on-res',
      systemState: 'active',
      stageOutcome: null,
    });
    expect(press.cancelForRecord).toHaveBeenCalledWith(tx, 'letter', LETTER_ID);
    expect(eventBus.emit).toHaveBeenCalledWith(
      tx,
      'correspondence.letter_stage_changed',
      expect.objectContaining({
        letterId: LETTER_ID,
        fromStageId: 'st-in-progress',
        toStageId: 'st-on-res',
        audience: [USER_ID],
      }),
      expect.anything(),
    );
  });

  it('эмитит correspondence.letter_assignments_updated и пересчитывает оба письма при перепривязке подзадачи (#1454)', async () => {
    const OLD_PARENT = '10000000-0000-4000-8000-000000000009';
    const OTHER_LETTER = '20000000-0000-4000-8000-000000000002';
    const tx = {};
    const txRunner = { run: vi.fn((fn: (t: unknown) => Promise<void>) => fn(tx)) };
    const letters = {
      lock: vi.fn().mockResolvedValue(undefined),
      findDetailById: vi.fn().mockImplementation(async (id: string) => ({
        id,
        deletedAt: null,
        assignmentsTotal: 1,
        assignmentsClosed: 0,
        assignmentsSpentMinutes: 60,
      })),
      update: vi.fn().mockResolvedValue(undefined),
    };
    const origins = {
      rootLetterOriginOf: vi
        .fn()
        .mockImplementation(async (id: string) =>
          id === TASK_ID ? LETTER_ID : id === OLD_PARENT ? OTHER_LETTER : null,
        ),
      statsForSource: vi.fn().mockResolvedValue({ total: 1, closed: 0, spentMinutes: 30 }),
    };
    const eventBus = { emit: vi.fn().mockResolvedValue(undefined) };
    const audience = { routingFor: vi.fn().mockResolvedValue({ audience: [USER_ID] }) };
    const handler = new LetterAssignmentStatsHandler(
      txRunner as never,
      letters as never,
      origins as never,
      undefined,
      undefined,
      eventBus as never,
      audience as never,
    );

    // Правка заголовка без смены parentId игнорируется.
    await handler.handle(eventOf(TASK_EVENTS.UPDATED, { taskId: TASK_ID, fields: ['title'] }));
    expect(letters.update).not.toHaveBeenCalled();

    // Перепривязка подзадачи пересчитывает письмо нового и старого родителя и шлёт WS-событие.
    await handler.handle(
      eventOf(TASK_EVENTS.UPDATED, {
        taskId: TASK_ID,
        fields: ['parentId'],
        previousParentId: OLD_PARENT,
      }),
    );
    expect(letters.update).toHaveBeenCalledTimes(2);
    expect(eventBus.emit).toHaveBeenCalledWith(
      tx,
      'correspondence.letter_assignments_updated',
      expect.objectContaining({ letterId: LETTER_ID, audience: [USER_ID] }),
      expect.anything(),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      tx,
      'correspondence.letter_assignments_updated',
      expect.objectContaining({ letterId: OTHER_LETTER, audience: [USER_ID] }),
      expect.anything(),
    );
  });
});

describe('LetterHoldersUserDeactivatedHandler (#465)', () => {
  it('пересчитывает держателей всех писем уволенного сотрудника', async () => {
    const tx = {};
    const txRunner = { run: vi.fn((fn: (t: unknown) => Promise<void>) => fn(tx)) };
    const repo = { letterIdsByUser: vi.fn().mockResolvedValue([LETTER_ID]) };
    const holders = { recompute: vi.fn().mockResolvedValue({ added: [], removed: [USER_ID] }) };
    const handler = new LetterHoldersUserDeactivatedHandler(
      txRunner as never,
      repo as never,
      holders as never,
    );

    await handler.handle(eventOf(DIRECTORY_EVENTS.USER_DEACTIVATED, { userId: USER_ID }));

    expect(repo.letterIdsByUser).toHaveBeenCalledWith(USER_ID);
    expect(holders.recompute).toHaveBeenCalledWith(tx, LETTER_ID);
  });
});
