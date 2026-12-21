import { ABSENCE_EVENTS, DEFAULT_ABSENCE_SETTINGS } from '@nodus/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

const {
  queueAddMock,
  queueCloseMock,
  queueOnMock,
  upsertJobSchedulerMock,
  workerCloseMock,
  workerOnMock,
  workerHandlers,
  createRedisClientMock,
  duplicateRedisClientMock,
  redisDisconnectMock,
} = vi.hoisted(() => ({
  queueAddMock: vi.fn(async () => undefined),
  queueCloseMock: vi.fn(async () => undefined),
  queueOnMock: vi.fn(),
  upsertJobSchedulerMock: vi.fn(async () => undefined),
  workerCloseMock: vi.fn(async () => undefined),
  workerOnMock: vi.fn(),
  workerHandlers: [] as Array<() => Promise<void>>,
  createRedisClientMock: vi.fn(() => ({ disconnect: redisDisconnectMock })),
  duplicateRedisClientMock: vi.fn(() => ({ disconnect: redisDisconnectMock })),
  redisDisconnectMock: vi.fn(),
}));

vi.mock('bullmq', () => ({
  Queue: class MockQueue {
    add = queueAddMock;
    close = queueCloseMock;
    on = queueOnMock;
    upsertJobScheduler = upsertJobSchedulerMock;
  },
  Worker: class MockWorker {
    constructor(_name: string, processor: () => Promise<void>) {
      workerHandlers.push(processor);
    }
    on = workerOnMock;
    close = workerCloseMock;
  },
}));

vi.mock('../../../core/redis/redis-connection.js', () => ({
  createRedisClient: createRedisClientMock,
  duplicateRedisClient: duplicateRedisClientMock,
}));

import { AbsenceRemindersJob } from './absence-reminders.job.js';
import { AbsenceRemindersService } from './absence-reminders.service.js';

const USER_1 = '00000000-0000-4000-8000-000000000001';
const USER_2 = '00000000-0000-4000-8000-000000000002';
const HR_1 = '00000000-0000-4000-8000-000000000010';
const HR_2 = '00000000-0000-4000-8000-000000000011';

/** Собирает минимальную запись планового отсутствия для тестов воркера. */
function makeAbsenceRow(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: '00000000-0000-4000-8000-000000000101',
    userId: USER_1,
    type: 'vacation' as const,
    status: 'planned' as const,
    startDate: '2026-12-30',
    startTime: null,
    endTime: null,
    endDate: '2027-01-05',
    comment: null,
    substituteId: null,
    createdById: USER_1,
    decisionComment: null,
    decidedById: null,
    decidedAt: null,
    employeeSeenAt: null,
    employeeSeenTier: null,
    reminderSentAt: null,
    dueReminderSentAt: null,
    createdAt: new Date('2026-12-01T08:00:00.000Z'),
    updatedAt: new Date('2026-12-01T08:00:00.000Z'),
    ...overrides,
  };
}

/** Создаёт сервис напоминаний с изолированными моками зависимостей. */
function setupService(
  options: {
    enabled?: boolean;
    notifyEmployee?: boolean;
    batches?: ReturnType<typeof makeAbsenceRow>[][];
    claimResult?: (id: string, urgency: 'normal' | 'urgent') => boolean;
  } = {},
) {
  const batches = options.batches ?? [[]];
  let batchIdx = 0;
  const requestsRepo = {
    findPlannedReminderCandidates: vi.fn(async () => batches[batchIdx++] ?? []),
    claimReminderMark: vi.fn(async (id: string, urgency: 'normal' | 'urgent') =>
      options.claimResult ? options.claimResult(id, urgency) : true,
    ),
  };
  const access = {
    buildApproverDirectory: vi.fn(async () => ({
      companyApproverIds: [HR_1, USER_1],
      subordinateApprovers: new Map([[HR_2, new Set([USER_1, USER_2])]]),
    })),
    approversForUser: vi.fn((_dir: unknown, _uid: string, excludeId?: string | null) =>
      [HR_1, HR_2, USER_1].filter((id) => id !== excludeId),
    ),
  };
  const settingsStore = {
    get: vi.fn(async () => ({
      value: {
        ...DEFAULT_ABSENCE_SETTINGS,
        notifyEmployee: options.notifyEmployee ?? true,
      },
      updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    })),
  };
  const featureFlags = { isEnabled: vi.fn(async () => options.enabled ?? true) };
  const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
  const emitted: Array<{ type: string; payload: Record<string, unknown>; meta: unknown }> = [];
  const eventBus = {
    emit: vi.fn(async (_tx, type: string, payload: Record<string, unknown>, meta: unknown) => {
      emitted.push({ type, payload, meta });
    }),
  };
  const logger = { setContext: vi.fn(), info: vi.fn(), warn: vi.fn() };

  const service = new AbsenceRemindersService(
    requestsRepo as never,
    access as never,
    settingsStore as never,
    featureFlags as never,
    txRunner as never,
    eventBus as never,
    logger as never,
  );
  return { service, requestsRepo, access, settingsStore, emitted };
}

describe('AbsenceRemindersService и AbsenceRemindersJob (#1485)', () => {
  const prevWorkersDisabled = process.env.NODUS_WORKERS_DISABLED;
  const prevRedisUrl = process.env.REDIS_URL;

  afterEach(() => {
    vi.clearAllMocks();
    workerHandlers.length = 0;
    if (prevWorkersDisabled === undefined) delete process.env.NODUS_WORKERS_DISABLED;
    else process.env.NODUS_WORKERS_DISABLED = prevWorkersDisabled;
    if (prevRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = prevRedisUrl;
  });

  it('sweepOnce отправляет normal и urgent, пропускает уже отправленные и конкурентные дубли', async () => {
    const now = new Date('2026-12-15T05:30:00.000Z'); // 08:30 Europe/Minsk, вторник
    const normalRow = makeAbsenceRow({ id: 'abs-normal', startDate: '2026-12-30' });
    const urgentRow = makeAbsenceRow({ id: 'abs-urgent', userId: USER_2, startDate: '2026-12-17' });
    const alreadyNormal = makeAbsenceRow({
      id: 'abs-sent-normal',
      startDate: '2026-12-31',
      reminderSentAt: new Date('2026-12-14T05:30:00.000Z'),
    });
    const alreadyUrgent = makeAbsenceRow({
      id: 'abs-sent-urgent',
      startDate: '2026-12-16',
      dueReminderSentAt: new Date('2026-12-14T05:30:00.000Z'),
    });
    const lostRace = makeAbsenceRow({ id: 'abs-race', startDate: '2026-12-16' });

    const { service, access, emitted } = setupService({
      batches: [[normalRow, urgentRow, alreadyNormal, alreadyUrgent, lostRace]],
      claimResult: (id) => id !== 'abs-race',
    });

    const res = await service.sweepOnce(now);
    expect(res).toEqual({ scanned: 5, notified: 2 });
    expect(access.buildApproverDirectory).toHaveBeenCalledTimes(1);

    // 2 напоминания + 1 агрегированный COUNTERS_CHANGED на пачку (защита от WS-шторма).
    expect(emitted).toHaveLength(3);
    expect(emitted[0]).toMatchObject({
      type: ABSENCE_EVENTS.REMINDER,
      payload: {
        absenceId: 'abs-normal',
        userId: USER_1,
        urgency: 'normal',
        recipientIds: [HR_1, HR_2],
        notifyEmployee: true,
      },
      meta: { actorId: null, aggregateType: 'absence', aggregateId: 'abs-normal' },
    });
    expect(emitted[1]).toMatchObject({
      type: ABSENCE_EVENTS.REMINDER,
      payload: { absenceId: 'abs-urgent', userId: USER_2, urgency: 'urgent' },
    });
    expect(emitted[2]).toMatchObject({
      type: ABSENCE_EVENTS.COUNTERS_CHANGED,
      payload: { audience: [USER_1, HR_1, HR_2, USER_2], reason: 'reminder' },
    });
  });

  it('повторный sweepOnce с выставленными метками даёт 0 дублей', async () => {
    const now = new Date('2026-12-15T05:30:00.000Z');
    const row = makeAbsenceRow({
      id: 'abs-dup',
      startDate: '2026-12-17',
      reminderSentAt: now,
      dueReminderSentAt: now,
    });
    const { service, requestsRepo, emitted } = setupService({ batches: [[row]] });
    const res = await service.sweepOnce(now);
    expect(res).toEqual({ scanned: 1, notified: 0 });
    expect(requestsRepo.claimReminderMark).not.toHaveBeenCalled();
    expect(emitted).toHaveLength(0);
  });

  it('при notifyEmployee=false всё равно включает userId в audience события counters_changed', async () => {
    const now = new Date('2026-12-15T05:30:00.000Z');
    const row = makeAbsenceRow({ id: 'abs-no-emp', startDate: '2026-12-30' });
    const { service, emitted } = setupService({ notifyEmployee: false, batches: [[row]] });

    const res = await service.sweepOnce(now);
    expect(res).toEqual({ scanned: 1, notified: 1 });
    expect(emitted[0]!.payload.notifyEmployee).toBe(false);
    expect(emitted[1]).toMatchObject({
      type: ABSENCE_EVENTS.COUNTERS_CHANGED,
      payload: { audience: [USER_1, HR_1, HR_2], reason: 'reminder' },
    });
  });

  it('при выключенном флаге absences не читает настройки и возвращает нули', async () => {
    const { service, settingsStore, requestsRepo } = setupService({ enabled: false });
    const res = await service.sweepOnce(new Date('2026-12-15T05:30:00.000Z'));
    expect(res).toEqual({ scanned: 0, notified: 0 });
    expect(settingsStore.get).not.toHaveBeenCalled();
    expect(requestsRepo.findPlannedReminderCandidates).not.toHaveBeenCalled();
  });

  it('AbsenceRemindersJob: уважает NODUS_WORKERS_DISABLED и корректно поднимает/гасит BullMQ', async () => {
    const sweepOnce = vi.fn(async () => ({ scanned: 0, notified: 0 }));
    const logger = { setContext: vi.fn(), warn: vi.fn() };

    process.env.NODUS_WORKERS_DISABLED = '1';
    process.env.REDIS_URL = 'redis://localhost:6379';
    const disabledJob = new AbsenceRemindersJob({ sweepOnce } as never, logger as never);
    await disabledJob.onModuleInit();
    await disabledJob.onModuleDestroy();
    expect(createRedisClientMock).not.toHaveBeenCalled();
    expect(upsertJobSchedulerMock).not.toHaveBeenCalled();

    delete process.env.NODUS_WORKERS_DISABLED;
    const job = new AbsenceRemindersJob({ sweepOnce } as never, logger as never);
    await job.onModuleInit();

    expect(createRedisClientMock).toHaveBeenCalledWith(
      'redis://localhost:6379',
      'absence-reminders-queue',
      { maxRetriesPerRequest: null },
    );
    expect(duplicateRedisClientMock).toHaveBeenCalledTimes(1);
    expect(upsertJobSchedulerMock).toHaveBeenCalledWith(
      'absence-reminders-daily',
      expect.objectContaining({ pattern: '30 8 * * *' }),
      expect.objectContaining({
        name: 'sweep',
        opts: expect.objectContaining({ attempts: 3 }),
      }),
    );
    expect(queueAddMock).toHaveBeenCalledWith(
      'sweep-startup',
      {},
      expect.objectContaining({ delay: 30_000, attempts: 3, removeOnFail: true }),
    );
    expect(workerHandlers).toHaveLength(1);
    await workerHandlers[0]!();
    expect(sweepOnce).toHaveBeenCalledTimes(1);

    await job.onModuleDestroy();
    expect(workerCloseMock).toHaveBeenCalledTimes(1);
    expect(queueCloseMock).toHaveBeenCalledTimes(1);
    expect(redisDisconnectMock).toHaveBeenCalledTimes(2);
  });

  it('AbsenceRemindersJob: подписывается на событие error очереди и логирует warn (W9-08)', async () => {
    delete process.env.NODUS_WORKERS_DISABLED;
    process.env.REDIS_URL = 'redis://localhost:6379';
    const logger = { setContext: vi.fn(), warn: vi.fn() };
    const job = new AbsenceRemindersJob(
      { sweepOnce: vi.fn(async () => ({ scanned: 0, notified: 0 })) } as never,
      logger as never,
    );

    await job.onModuleInit();

    const errorCall = queueOnMock.mock.calls.find(([event]) => event === 'error');
    expect(errorCall).toBeDefined();
    const queueError = new Error('redis connection lost');
    (errorCall![1] as (err: Error) => void)(queueError);
    expect(logger.warn).toHaveBeenCalledWith(
      { err: queueError },
      'Ошибка очереди напоминаний отсутствий',
    );
    await job.onModuleDestroy();
  });
});
