import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const queueAdd = vi.fn();
  const queueGetJob = vi.fn();
  const queueUpsertJobScheduler = vi.fn(async () => undefined);
  const queueClose = vi.fn(async () => undefined);
  const workerClose = vi.fn(async () => undefined);
  const workerHandlers = new Map<string, (...args: unknown[]) => void>();
  let workerProcessor: ((job: { data: unknown }) => Promise<void>) | null = null;
  let workerOpts: Record<string, unknown> | null = null;
  let workerName: string | null = null;
  const redisDisconnect = vi.fn();
  const createRedisClient = vi.fn((): { disconnect: typeof redisDisconnect; status?: string } => ({
    disconnect: redisDisconnect,
    status: 'ready',
  }));

  return {
    queueAdd,
    queueGetJob,
    queueUpsertJobScheduler,
    queueClose,
    workerClose,
    workerHandlers,
    getWorkerProcessor: () => workerProcessor,
    setWorkerProcessor: (fn: (job: { data: unknown }) => Promise<void>) => {
      workerProcessor = fn;
    },
    getWorkerOpts: () => workerOpts,
    setWorkerOpts: (opts: Record<string, unknown>) => {
      workerOpts = opts;
    },
    getWorkerName: () => workerName,
    setWorkerName: (name: string | null) => {
      workerName = name;
    },
    redisDisconnect,
    createRedisClient,
  };
});

vi.mock('bullmq', () => ({
  Queue: class MockQueue {
    add = mocks.queueAdd;
    getJob = mocks.queueGetJob;
    upsertJobScheduler = mocks.queueUpsertJobScheduler;
    close = mocks.queueClose;
  },
  Worker: class MockWorker {
    close = mocks.workerClose;
    constructor(
      name: string,
      processor: (job: { data: unknown }) => Promise<void>,
      opts: Record<string, unknown>,
    ) {
      mocks.setWorkerName(name);
      mocks.setWorkerProcessor(processor);
      mocks.setWorkerOpts(opts);
    }
    on(event: string, handler: (...args: unknown[]) => void): void {
      mocks.workerHandlers.set(event, handler);
    }
  },
}));

vi.mock('../../../core/redis/redis-connection.js', () => ({
  createRedisClient: mocks.createRedisClient,
}));

import type { PinoLogger } from 'nestjs-pino';
import type { StorageIndexService } from './storage-index.service.js';
import {
  STORAGE_MAINTENANCE_PREFIX,
  STORAGE_MAINTENANCE_QUEUE,
  STORAGE_REINDEX_SCHEDULER_ID,
  StorageMaintenanceQueue,
} from './storage-maintenance.queue.js';

/** Создаёт моки сервиса индексации и логгера. */
function makeDeps() {
  const indexService = {
    reindexFileIds: vi.fn(async () => 2),
    reindexAll: vi.fn(async () => ({ indexedCount: 10, indexedAt: '2026-12-20T00:00:00.000Z' })),
  };
  const logger = {
    setContext: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
  };
  return { indexService, logger };
}

describe('StorageMaintenanceQueue', () => {
  const prevRedisUrl = process.env.REDIS_URL;
  const prevWorkersDisabled = process.env.NODUS_WORKERS_DISABLED;

  beforeEach(() => {
    process.env.REDIS_URL = 'redis://localhost:6379';
    delete process.env.NODUS_WORKERS_DISABLED;
    mocks.queueAdd.mockReset();
    mocks.queueGetJob.mockReset();
    mocks.queueUpsertJobScheduler.mockClear();
    mocks.queueClose.mockClear();
    mocks.workerClose.mockClear();
    mocks.redisDisconnect.mockClear();
    mocks.createRedisClient.mockClear();
    mocks.workerHandlers.clear();
    mocks.setWorkerName(null);
  });

  afterEach(() => {
    if (prevRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = prevRedisUrl;
    if (prevWorkersDisabled === undefined) delete process.env.NODUS_WORKERS_DISABLED;
    else process.env.NODUS_WORKERS_DISABLED = prevWorkersDisabled;
  });

  it('бросает ошибку при отсутствии REDIS_URL', () => {
    delete process.env.REDIS_URL;
    const { indexService, logger } = makeDeps();
    expect(
      () =>
        new StorageMaintenanceQueue(
          indexService as unknown as StorageIndexService,
          logger as unknown as PinoLogger,
        ),
    ).toThrow('REDIS_URL не задан');
  });

  it('enqueueReindexAll ставит джоб с debounce 5_000 мс, rerun при active и пропускает при занятом rerun', async () => {
    const { indexService, logger } = makeDeps();
    const queue = new StorageMaintenanceQueue(
      indexService as unknown as StorageIndexService,
      logger as unknown as PinoLogger,
    );

    mocks.queueGetJob.mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined);
    await expect(queue.enqueueReindexAll()).resolves.toBe(true);
    expect(mocks.queueAdd).toHaveBeenCalledWith(
      'reindex-all',
      { kind: 'reindex-all' },
      expect.objectContaining({ jobId: 'storage-reindex-all', attempts: 2, delay: 5_000 }),
    );

    // Активен основной джоб — ставится отложенный слот rerun с debounce 5_000 мс.
    mocks.queueAdd.mockClear();
    mocks.queueGetJob
      .mockResolvedValueOnce({ getState: vi.fn(async () => 'active') })
      .mockResolvedValueOnce(undefined);
    await expect(queue.enqueueReindexAll()).resolves.toBe(true);
    expect(mocks.queueAdd).toHaveBeenCalledWith(
      'reindex-all',
      { kind: 'reindex-all' },
      expect.objectContaining({ jobId: 'storage-reindex-all-rerun', attempts: 2, delay: 5_000 }),
    );

    // Оба слота уже активны — повторная постановка пропускается, но результат true (задача уже в работе).
    mocks.queueAdd.mockClear();
    mocks.queueGetJob
      .mockResolvedValueOnce({ getState: vi.fn(async () => 'active') })
      .mockResolvedValueOnce({ getState: vi.fn(async () => 'active') });
    await expect(queue.enqueueReindexAll()).resolves.toBe(true);
    expect(mocks.queueAdd).not.toHaveBeenCalled();

    mocks.queueGetJob.mockRejectedValueOnce(new Error('redis down'));
    await expect(queue.enqueueReindexAll()).resolves.toBe(false);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('при connection.status !== ready быстро пропускает постановку задач с результатом false без queue.add', async () => {
    mocks.createRedisClient.mockReturnValueOnce({
      disconnect: mocks.redisDisconnect,
      status: 'reconnecting',
    });
    const { indexService, logger } = makeDeps();
    const queue = new StorageMaintenanceQueue(
      indexService as unknown as StorageIndexService,
      logger as unknown as PinoLogger,
    );

    await expect(queue.enqueueReindexAll()).resolves.toBe(false);
    await expect(queue.enqueueReindexFiles(['f-1'])).resolves.toBe(false);
    expect(mocks.queueGetJob).not.toHaveBeenCalled();
    expect(mocks.queueAdd).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });

  it('enqueueReindexFiles дедуплицирует IDs, игнорирует пустой массив и перехватывает ошибки', async () => {
    const { indexService, logger } = makeDeps();
    const queue = new StorageMaintenanceQueue(
      indexService as unknown as StorageIndexService,
      logger as unknown as PinoLogger,
    );

    await expect(queue.enqueueReindexFiles([])).resolves.toBe(true);
    expect(mocks.queueAdd).not.toHaveBeenCalled();

    await expect(queue.enqueueReindexFiles(['f-1', 'f-2', 'f-1'])).resolves.toBe(true);
    expect(mocks.queueAdd).toHaveBeenCalledWith(
      'reindex-files',
      { kind: 'reindex-files', fileIds: ['f-1', 'f-2'] },
      expect.objectContaining({ attempts: 3 }),
    );

    mocks.queueAdd.mockRejectedValueOnce(new Error('write error'));
    await expect(queue.enqueueReindexFiles(['f-3'])).resolves.toBe(false);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('onModuleInit пропускает воркер при NODUS_WORKERS_DISABLED=true', async () => {
    process.env.NODUS_WORKERS_DISABLED = 'true';
    const { indexService, logger } = makeDeps();
    const queue = new StorageMaintenanceQueue(
      indexService as unknown as StorageIndexService,
      logger as unknown as PinoLogger,
    );

    await queue.onModuleInit();
    expect(mocks.queueUpsertJobScheduler).not.toHaveBeenCalled();
    expect(mocks.getWorkerName()).toBeNull();

    await queue.onModuleDestroy();
    expect(mocks.queueClose).toHaveBeenCalledTimes(1);
    expect(mocks.redisDisconnect).toHaveBeenCalledTimes(1);
  });

  it('onModuleInit поднимает scheduler и worker, обрабатывает задачи и корректно закрывается', async () => {
    const { indexService, logger } = makeDeps();
    const queue = new StorageMaintenanceQueue(
      indexService as unknown as StorageIndexService,
      logger as unknown as PinoLogger,
    );

    await queue.onModuleInit();
    expect(mocks.queueUpsertJobScheduler).toHaveBeenCalledWith(
      STORAGE_REINDEX_SCHEDULER_ID,
      { every: 6 * 3_600_000 },
      expect.objectContaining({ name: 'reindex-all', data: { kind: 'reindex-all' } }),
    );
    expect(mocks.getWorkerName()).toBe(STORAGE_MAINTENANCE_QUEUE);
    expect(mocks.getWorkerOpts()).toMatchObject({
      prefix: STORAGE_MAINTENANCE_PREFIX,
      concurrency: 1,
      lockDuration: 180_000,
    });

    const processor = mocks.getWorkerProcessor()!;
    await processor({ data: { kind: 'reindex-files', fileIds: ['f-1'] } });
    expect(indexService.reindexFileIds).toHaveBeenCalledWith(['f-1']);

    await processor({ data: { kind: 'reindex-all' } });
    expect(indexService.reindexAll).toHaveBeenCalledWith({ silentIfBusy: true });

    mocks.workerHandlers.get('error')?.(new Error('socket lost'));
    mocks.workerHandlers.get('failed')?.(
      { id: 'j-1', data: { kind: 'reindex-all' } },
      new Error('boom'),
    );
    expect(logger.warn).toHaveBeenCalledTimes(2);

    await queue.onModuleDestroy();
    expect(mocks.workerClose).toHaveBeenCalledTimes(1);
    expect(mocks.queueClose).toHaveBeenCalledTimes(1);
    expect(mocks.redisDisconnect).toHaveBeenCalledTimes(2);
  });

  it('onModuleInit перехватывает ошибку upsertJobScheduler, логирует warn и всё равно поднимает worker', async () => {
    mocks.queueUpsertJobScheduler.mockRejectedValueOnce(new Error('redis unavailable'));
    const { indexService, logger } = makeDeps();
    const queue = new StorageMaintenanceQueue(
      indexService as unknown as StorageIndexService,
      logger as unknown as PinoLogger,
    );

    await expect(queue.onModuleInit()).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(mocks.getWorkerName()).toBe(STORAGE_MAINTENANCE_QUEUE);
    await queue.onModuleDestroy();
  });
});
