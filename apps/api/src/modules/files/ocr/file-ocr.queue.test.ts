import { beforeEach, describe, expect, it, vi } from 'vitest';

const bullMocks = vi.hoisted(() => {
  const queueAdd = vi.fn();
  const queueGetJobCounts = vi.fn(async () => ({
    wait: 5,
    prioritized: 10,
    active: 2,
    delayed: 0,
  }));
  const queueGetCountsPerPriority = vi.fn(async () => ({ '1': 0, '5': 0 }));
  const queueClose = vi.fn(async () => undefined);
  const workerClose = vi.fn(async () => undefined);
  const workerHandlers = new Map<string, (...args: unknown[]) => void>();
  let workerProcessor: ((job: { data: unknown }) => Promise<void>) | null = null;
  let workerOpts: Record<string, unknown> | null = null;
  const redisDisconnect = vi.fn();
  const createRedisClient = vi.fn((): { disconnect: typeof redisDisconnect; status?: string } => ({
    disconnect: redisDisconnect,
    status: 'ready',
  }));

  return {
    queueAdd,
    queueGetJobCounts,
    queueGetCountsPerPriority,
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
  DelayedError: class MockDelayedError extends Error {
    override name = 'DelayedError';
  },
  UnrecoverableError: class MockUnrecoverableError extends Error {
    override name = 'UnrecoverableError';
  },
  Queue: class MockQueue {
    add = bullMocks.queueAdd;
    getJobCounts = bullMocks.queueGetJobCounts;
    getCountsPerPriority = bullMocks.queueGetCountsPerPriority;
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

import { getFileOcrConfig } from './file-ocr.config.js';
import { FileOcrQueue } from './file-ocr.queue.js';
import { FileOcrWorker } from './file-ocr.worker.js';

const mockLogger = {
  setContext: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
};

describe('FileOcrQueue и FileOcrWorker', () => {
  beforeEach(() => {
    process.env.REDIS_URL = 'redis://localhost:6379';
    bullMocks.queueAdd.mockReset();
    bullMocks.queueGetJobCounts.mockReset();
    bullMocks.queueGetJobCounts.mockResolvedValue({
      wait: 5,
      prioritized: 10,
      active: 2,
      delayed: 0,
    });
    bullMocks.queueGetCountsPerPriority.mockReset();
    bullMocks.queueGetCountsPerPriority.mockResolvedValue({ '1': 0, '5': 0 });
    bullMocks.queueClose.mockClear();
    bullMocks.workerClose.mockClear();
    bullMocks.redisDisconnect.mockClear();
    bullMocks.createRedisClient.mockClear();
    bullMocks.workerHandlers.clear();
  });

  it('ставит triage с настраиваемыми приоритетами (письма=1, БЗ=5, chat_doc=8, chat_image=20) и jobId без двоеточий', async () => {
    const config = getFileOcrConfig({
      OCR_PRIORITY_LETTER: '1',
      OCR_PRIORITY_DOCUMENT: '5',
      OCR_PRIORITY_CHAT_DOC: '8',
      OCR_PRIORITY_TAIL: '10',
      OCR_PRIORITY_CHAT_IMAGE: '20',
    });
    const queue = new FileOcrQueue(config, mockLogger as never);

    await queue.enqueueTriage('file-1', 'letter', 2);
    await queue.enqueueTriage('file-2', 'document', 1);
    await queue.enqueueTriage('file-3', 'chat_doc', 1);
    await queue.enqueueTriage('file-4', 'chat_image', 1);

    expect(bullMocks.queueAdd).toHaveBeenNthCalledWith(
      1,
      'triage',
      { kind: 'triage', fileId: 'file-1', version: 2, sourceKind: 'letter' },
      expect.objectContaining({ jobId: 'ocr-triage-file-1-v2', priority: 1 }),
    );
    expect(bullMocks.queueAdd).toHaveBeenNthCalledWith(
      2,
      'triage',
      { kind: 'triage', fileId: 'file-2', version: 1, sourceKind: 'document' },
      expect.objectContaining({ jobId: 'ocr-triage-file-2-v1', priority: 5 }),
    );
    expect(bullMocks.queueAdd).toHaveBeenNthCalledWith(
      3,
      'triage',
      { kind: 'triage', fileId: 'file-3', version: 1, sourceKind: 'chat_doc' },
      expect.objectContaining({ jobId: 'ocr-triage-file-3-v1', priority: 8 }),
    );
    expect(bullMocks.queueAdd).toHaveBeenNthCalledWith(
      4,
      'triage',
      { kind: 'triage', fileId: 'file-4', version: 1, sourceKind: 'chat_image' },
      expect.objectContaining({ jobId: 'ocr-triage-file-4-v1', priority: 20 }),
    );

    await queue.enqueueChunk(
      {
        fileId: 'file-1',
        version: 2,
        fileKind: 'pdf',
        pages: [3, 4, 5],
        sourceKind: 'letter',
        contentSha256: 'abc',
      },
      10,
    );
    expect(bullMocks.queueAdd).toHaveBeenNthCalledWith(
      5,
      'chunk',
      expect.objectContaining({ kind: 'chunk', pages: [3, 4, 5] }),
      expect.objectContaining({ jobId: 'ocr-chunk-file-1-v2-p3-5', priority: 10 }),
    );

    await queue.onModuleDestroy();
    expect(bullMocks.queueClose).toHaveBeenCalledOnce();
    expect(bullMocks.redisDisconnect).toHaveBeenCalledOnce();
  });

  it('воркер отключает heartbeat, маршрутизирует triage/chunk и помечает failed после исчерпания попыток', async () => {
    const service = {
      processTriage: vi.fn(async () => undefined),
      processChunk: vi.fn(async () => undefined),
      markFailed: vi.fn(async () => undefined),
    };
    const config = getFileOcrConfig({ OCR_CONCURRENCY: '2' });
    const worker = new FileOcrWorker(config, service as never, mockLogger as never);
    await worker.onModuleInit();

    expect(bullMocks.createRedisClient).toHaveBeenCalledWith(
      'redis://localhost:6379',
      'api:bull:file-ocr:worker',
      { maxRetriesPerRequest: null },
      { heartbeat: false },
    );
    expect(bullMocks.getWorkerOpts()).toMatchObject({ concurrency: 2, prefix: 'nodus' });

    const processor = bullMocks.getWorkerProcessor()!;
    await processor({ data: { kind: 'triage', fileId: 'f1', sourceKind: 'letter' } });
    await processor({
      data: {
        kind: 'chunk',
        fileId: 'f1',
        version: 1,
        fileKind: 'pdf',
        pages: [1, 2],
        sourceKind: 'letter',
        contentSha256: 'sha',
      },
    });
    expect(service.processTriage).toHaveBeenCalledOnce();
    expect(service.processChunk).toHaveBeenCalledOnce();

    const failedHandler = bullMocks.workerHandlers.get('failed')!;
    const failedJobData = {
      kind: 'chunk',
      fileId: 'f1',
      version: 1,
      fileKind: 'pdf',
      pages: [1, 2],
      sourceKind: 'letter',
      contentSha256: 'sha',
    };
    failedHandler(
      { data: failedJobData, attemptsMade: 3, opts: { attempts: 3 } },
      new Error('timeout'),
    );
    expect(service.markFailed).toHaveBeenCalledWith(failedJobData, 'timeout');

    await worker.onModuleDestroy();
    expect(bullMocks.workerClose).toHaveBeenCalledOnce();
  });

  it('ограничивает OCR_CONCURRENCY (1..4) и зажимает streamThresholdBytes <= maxInMemoryFileBytes (#1499, #1899)', () => {
    expect(getFileOcrConfig({}).concurrency).toBe(1);
    expect(getFileOcrConfig({ OCR_CONCURRENCY: '0' }).concurrency).toBe(1);
    expect(getFileOcrConfig({ OCR_CONCURRENCY: '-5' }).concurrency).toBe(1);
    expect(getFileOcrConfig({ OCR_CONCURRENCY: '3' }).concurrency).toBe(3);
    expect(getFileOcrConfig({ OCR_CONCURRENCY: '99' }).concurrency).toBe(4);
    expect(getFileOcrConfig({ OCR_CONCURRENCY: 'abc' }).concurrency).toBe(1);
    // При сниженном OCR_MAX_IN_MEMORY_FILE_BYTES (32 МБ) потоковый порог не может его превышать (нет «мёртвой зоны»).
    const clamped = getFileOcrConfig({
      OCR_MAX_IN_MEMORY_FILE_BYTES: String(32 * 1024 * 1024),
      OCR_STREAM_THRESHOLD_BYTES: String(80 * 1024 * 1024),
    });
    expect(clamped.streamThresholdBytes).toBe(32 * 1024 * 1024);
  });

  it('при connection.status !== ready тихо пропускает enqueueTriage и бросает ошибку в enqueueChunk при throwOnError=true', async () => {
    bullMocks.createRedisClient.mockReturnValueOnce({
      disconnect: bullMocks.redisDisconnect,
      status: 'reconnecting',
    });
    mockLogger.warn.mockClear();
    const queue = new FileOcrQueue(getFileOcrConfig({}), mockLogger as never);

    await expect(queue.enqueueTriage('file-offline', 'letter', 1)).resolves.toBeUndefined();
    const chunkData = {
      fileId: 'file-offline',
      version: 1,
      fileKind: 'pdf' as const,
      pages: [1],
      sourceKind: 'letter' as const,
      contentSha256: 'abc',
    };
    await expect(queue.enqueueChunk(chunkData, 10)).resolves.toBeUndefined();
    await expect(queue.enqueueChunk(chunkData, 10, { throwOnError: true })).rejects.toThrow(
      /Redis не готов/,
    );

    expect(bullMocks.queueAdd).not.toHaveBeenCalled();
    expect(mockLogger.warn).toHaveBeenCalledTimes(3);
    await queue.onModuleDestroy();
  });

  it('getPendingCount суммирует wait + prioritized + active + delayed и возвращает null при ошибке/офлайне (#1899)', async () => {
    bullMocks.queueGetJobCounts.mockResolvedValueOnce({
      wait: 4,
      prioritized: 12,
      active: 1,
      delayed: 3,
    });
    const queue = new FileOcrQueue(getFileOcrConfig({}), mockLogger as never);
    expect(await queue.getPendingCount()).toBe(20);

    bullMocks.queueGetJobCounts.mockRejectedValueOnce(new Error('redis timeout'));
    expect(await queue.getPendingCount()).toBeNull();
    await queue.onModuleDestroy();
  });

  it('getPendingCountForPriorities суммирует выбранные приоритеты + wait/active и fail-closed при сбое (#1941)', async () => {
    bullMocks.queueGetCountsPerPriority.mockResolvedValueOnce({ '1': 3, '5': 14 });
    bullMocks.queueGetJobCounts.mockResolvedValueOnce({
      wait: 2,
      prioritized: 110_000,
      active: 1,
      delayed: 50,
    });
    const queue = new FileOcrQueue(getFileOcrConfig({}), mockLogger as never);
    expect(await queue.getPendingCountForPriorities([0, 1, 5, 5])).toBe(20);
    expect(bullMocks.queueGetCountsPerPriority).toHaveBeenCalledWith([1, 5]);

    expect(await queue.getPendingCountForPriorities([])).toBe(0);

    bullMocks.queueGetCountsPerPriority.mockRejectedValueOnce(new Error('redis down'));
    expect(await queue.getPendingCountForPriorities([1, 5])).toBeNull();
    await queue.onModuleDestroy();
  });
});
