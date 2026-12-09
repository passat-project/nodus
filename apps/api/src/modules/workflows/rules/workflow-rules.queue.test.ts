import { afterEach, describe, expect, it, vi } from 'vitest';

const redisMocks = vi.hoisted(() => ({
  createRedisClient: vi.fn(),
  queueCtor: vi.fn(),
}));

vi.mock('../../../core/redis/redis-connection.js', () => ({
  createRedisClient: redisMocks.createRedisClient,
}));

vi.mock('bullmq', () => ({
  Queue: class MockQueue {
    constructor(name: string, opts: unknown) {
      redisMocks.queueCtor(name, opts);
    }
    close = vi.fn().mockResolvedValue(undefined);
  },
}));

import {
  WorkflowRulesQueue,
  isTransientRedisError,
  type RuleJobData,
} from './workflow-rules.queue.js';

const JOB: RuleJobData = {
  workflowId: '00000000-0000-4000-8000-000000000001',
  ruleIds: ['00000000-0000-4000-8000-000000000002'],
  recordKind: 'task',
  recordId: '00000000-0000-4000-8000-000000000003',
  eventId: '00000000-0000-4000-8000-000000000004',
};

/** Создаёт экземпляр продюсера с замоканным BullMQ-клиентом и статусом Redis. */
function makeQueue(addBulk: ReturnType<typeof vi.fn>, status = 'ready') {
  const logger = { setContext: vi.fn(), warn: vi.fn() };
  const queue = new WorkflowRulesQueue(logger as never);
  (queue as unknown as { queue: unknown; connection: unknown }).queue = { addBulk };
  (queue as unknown as { connection: unknown }).connection = { status };
  return { queue, logger };
}

describe('WorkflowRulesQueue (#1108)', () => {
  const prevRedisUrl = process.env.REDIS_URL;

  afterEach(() => {
    vi.clearAllMocks();
    if (prevRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = prevRedisUrl;
  });

  it('onModuleInit создаёт продюсер с fail-fast опциями Redis (enableOfflineQueue: false, maxRetriesPerRequest: 1)', () => {
    process.env.REDIS_URL = 'redis://localhost:6379/1';
    const fakeConnection = { status: 'ready', disconnect: vi.fn() };
    redisMocks.createRedisClient.mockReturnValueOnce(fakeConnection);

    const queue = new WorkflowRulesQueue({ setContext: vi.fn(), warn: vi.fn() } as never);
    queue.onModuleInit();

    expect(redisMocks.createRedisClient).toHaveBeenCalledWith(
      'redis://localhost:6379/1',
      'api:bull:workflow-rules',
      { enableOfflineQueue: false, maxRetriesPerRequest: 1 },
    );
    expect(redisMocks.queueCtor).toHaveBeenCalledWith('workflow-rules', {
      connection: fakeConnection,
      prefix: 'nodus',
    });
  });

  it('транзиентная сетевая ошибка Redis помечает ошибку retryForever', async () => {
    const addBulk = vi
      .fn()
      .mockRejectedValue(
        Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
      );
    const { queue } = makeQueue(addBulk, 'ready');

    await expect(queue.enqueue([JOB])).rejects.toMatchObject({ retryForever: true });
    expect(addBulk).toHaveBeenCalledTimes(1);
  });

  it('соединение не в статусе ready помечает ошибку retryForever', async () => {
    const addBulk = vi.fn().mockRejectedValue(new Error('redis down'));
    const { queue } = makeQueue(addBulk, 'reconnecting');

    await expect(queue.enqueue([JOB])).rejects.toMatchObject({ retryForever: true });
  });

  it('транзиентные ошибки Redis по тексту/имени (LOADING, Connection is closed, MaxRetriesPerRequestError) дают retryForever', () => {
    expect(isTransientRedisError(new Error('Connection is closed'), 'ready')).toBe(true);
    expect(isTransientRedisError(new Error('LOADING Redis is loading the dataset'), 'ready')).toBe(
      true,
    );
    const maxRetries = Object.assign(new Error('Reached max retries'), {
      name: 'MaxRetriesPerRequestError',
    });
    expect(isTransientRedisError(maxRetries, 'ready')).toBe(true);
  });

  it('программная ошибка при status === ready (Custom Id cannot contain :) пробрасывается БЕЗ retryForever', async () => {
    const rawError = new Error('Custom Id cannot contain :');
    const addBulk = vi.fn().mockRejectedValue(rawError);
    const { queue, logger } = makeQueue(addBulk, 'ready');

    const caught = await queue.enqueue([JOB]).catch((err) => err);
    expect(caught).toBe(rawError);
    expect((caught as { retryForever?: unknown }).retryForever).toBeUndefined();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('программные ошибки TypeError / WRONGTYPE при status === ready не считаются транзиентными', () => {
    expect(isTransientRedisError(new TypeError('bad job payload'), 'ready')).toBe(false);
    expect(isTransientRedisError(new Error('WRONGTYPE Operation against a key'), 'ready')).toBe(
      false,
    );
  });
});
