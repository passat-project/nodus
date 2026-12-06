import { beforeEach, describe, expect, it, vi } from 'vitest';

const bullMocks = vi.hoisted(() => {
  const queueAdd = vi.fn();
  const queueGetJob = vi.fn(async () => undefined);
  const queueClose = vi.fn(async () => undefined);
  const workerClose = vi.fn(async () => undefined);
  const workerHandlers = new Map<string, (...args: unknown[]) => void>();
  let workerProcessor: ((job: { data: unknown }) => Promise<void>) | null = null;
  let workerOpts: Record<string, unknown> | null = null;
  const redisDisconnect = vi.fn();
  const createRedisClient = vi.fn(() => ({ disconnect: redisDisconnect }));

  return {
    queueAdd,
    queueGetJob,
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
    redisDisconnect,
    createRedisClient,
  };
});

vi.mock('bullmq', () => ({
  Queue: class MockQueue {
    add = bullMocks.queueAdd;
    getJob = bullMocks.queueGetJob;
    close = bullMocks.queueClose;
  },
  Worker: class MockWorker {
    close = bullMocks.workerClose;
    constructor(
      _name: string,
      processor: (job: { data: unknown }) => Promise<void>,
      opts: Record<string, unknown>,
    ) {
      bullMocks.setWorkerProcessor(processor);
      bullMocks.setWorkerOpts(opts);
    }
    on(event: string, handler: (...args: unknown[]) => void): void {
      bullMocks.workerHandlers.set(event, handler);
    }
  },
}));

vi.mock('../../../core/redis/redis-connection.js', () => ({
  createRedisClient: bullMocks.createRedisClient,
}));

import { SEARCH_EMBED_PRIORITY, SearchEmbedQueue } from './search-embed.queue.js';
import { SearchEmbedWorker } from './search-embed.worker.js';

const mockLogger = { setContext: vi.fn(), warn: vi.fn(), info: vi.fn(), error: vi.fn() };

describe('SearchEmbedQueue и SearchEmbedWorker (#1251)', () => {
  beforeEach(() => {
    process.env.REDIS_URL = 'redis://localhost:6379';
    bullMocks.queueAdd.mockReset();
    bullMocks.queueGetJob.mockReset();
    bullMocks.queueGetJob.mockResolvedValue(undefined);
    bullMocks.queueClose.mockClear();
    bullMocks.workerClose.mockClear();
    bullMocks.redisDisconnect.mockClear();
    bullMocks.createRedisClient.mockClear();
    bullMocks.workerHandlers.clear();
    mockLogger.warn.mockClear();
  });

  it('является no-op без подключения к Redis при выключенных эмбеддингах', async () => {
    const disabled = { isAvailable: () => false };
    const queue = new SearchEmbedQueue(disabled as never, mockLogger as never);
    expect(await queue.enqueueSource('kb_page', 'p-1')).toBe(false);
    expect(bullMocks.createRedisClient).not.toHaveBeenCalled();
    await queue.onModuleDestroy();

    const worker = new SearchEmbedWorker(disabled as never, {} as never, mockLogger as never);
    worker.onModuleInit();
    expect(bullMocks.createRedisClient).not.toHaveBeenCalled();
    await worker.onModuleDestroy();
  });

  it('ставит задачу с jobId без двоеточий, приоритетом и мягко перехватывает ошибку Redis', async () => {
    const enabled = { isAvailable: () => true };
    const queue = new SearchEmbedQueue(enabled as never, mockLogger as never);

    expect(await queue.enqueueSource('kb_page', 'page-1', SEARCH_EMBED_PRIORITY.fresh)).toBe(true);
    expect(bullMocks.queueAdd).toHaveBeenCalledWith(
      'embed-source',
      { sourceType: 'kb_page', sourceId: 'page-1' },
      expect.objectContaining({
        jobId: 'embed-kb_page-page-1',
        priority: 1,
        attempts: 3,
      }),
    );

    bullMocks.queueAdd.mockRejectedValueOnce(new Error('redis down'));
    expect(await queue.enqueueSource('letter', 'l-1', SEARCH_EMBED_PRIORITY.backfill)).toBe(false);
    expect(mockLogger.warn).toHaveBeenCalledOnce();

    // Активный джоб → ставит отложенный rerun с другим jobId, чтобы правка не потерялась.
    bullMocks.queueGetJob.mockResolvedValueOnce({
      getState: async () => 'active',
      remove: vi.fn(),
    } as never);
    expect(await queue.enqueueSource('kb_page', 'page-active', 1)).toBe(true);
    expect(bullMocks.queueAdd).toHaveBeenLastCalledWith(
      'embed-source',
      { sourceType: 'kb_page', sourceId: 'page-active' },
      expect.objectContaining({
        jobId: 'embed-rerun-kb_page-page-active',
        delay: 500,
      }),
    );

    // Упавший джоб → удаляется перед повторной постановкой основного jobId.
    const removeFailed = vi.fn(async () => undefined);
    bullMocks.queueGetJob.mockResolvedValueOnce({
      getState: async () => 'failed',
      remove: removeFailed,
    } as never);
    expect(await queue.enqueueSource('kb_page', 'page-failed', 1)).toBe(true);
    expect(removeFailed).toHaveBeenCalledOnce();
    expect(bullMocks.queueAdd).toHaveBeenLastCalledWith(
      'embed-source',
      { sourceType: 'kb_page', sourceId: 'page-failed' },
      expect.objectContaining({ jobId: 'embed-kb_page-page-failed' }),
    );

    await queue.onModuleDestroy();
    expect(bullMocks.queueClose).toHaveBeenCalledOnce();
    expect(bullMocks.redisDisconnect).toHaveBeenCalledOnce();
  });

  it('воркер отключает heartbeat, обрабатывает job через SearchEmbedService и логирует failed', async () => {
    const enabled = { isAvailable: () => true };
    const service = { processSource: vi.fn(async () => ({ status: 'updated' })) };
    const worker = new SearchEmbedWorker(enabled as never, service as never, mockLogger as never);
    worker.onModuleInit();

    expect(bullMocks.createRedisClient).toHaveBeenCalledWith(
      'redis://localhost:6379',
      'api:bull:search-embed:worker',
      { maxRetriesPerRequest: null },
      { heartbeat: false },
    );
    expect(bullMocks.getWorkerOpts()).toMatchObject({ concurrency: 1, prefix: 'nodus' });

    const processor = bullMocks.getWorkerProcessor()!;
    await processor({ data: { sourceType: 'kb_page', sourceId: 'page-1' } });
    expect(service.processSource).toHaveBeenCalledWith(
      'kb_page',
      'page-1',
      expect.any(AbortSignal),
    );

    const failedHandler = bullMocks.workerHandlers.get('failed')!;
    failedHandler(
      { id: 'j1', data: { sourceType: 'kb_page', sourceId: 'page-1' } },
      new Error('oom'),
    );
    expect(mockLogger.warn).toHaveBeenCalledOnce();

    await worker.onModuleDestroy();
    expect(bullMocks.workerClose).toHaveBeenCalledOnce();
  });
});
