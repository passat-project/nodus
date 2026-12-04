import { afterEach, describe, expect, it, vi } from 'vitest';

const { queueAdd, queueGetJob, queueClose, redisDisconnect, workerClose, workerHandlers } =
  vi.hoisted(() => ({
    queueAdd: vi.fn().mockResolvedValue(undefined),
    queueGetJob: vi.fn(),
    queueClose: vi.fn().mockResolvedValue(undefined),
    redisDisconnect: vi.fn(),
    workerClose: vi.fn().mockResolvedValue(undefined),
    workerHandlers: new Map<string, (...args: unknown[]) => void>(),
  }));

vi.mock('bullmq', () => ({
  Queue: class MockQueue {
    add = queueAdd;
    getJob = queueGetJob;
    close = queueClose;
  },
  Worker: class MockWorker {
    constructor(
      public readonly name: string,
      public readonly processor: (job: {
        data: { attachmentId: string; fileId: string };
      }) => Promise<void>,
    ) {
      workerHandlers.set('__processor__', processor as never);
    }
    on(event: string, cb: (...args: unknown[]) => void) {
      workerHandlers.set(event, cb);
      return this;
    }
    close = workerClose;
  },
}));

vi.mock('../../../core/redis/redis-connection.js', () => ({
  createRedisClient: vi.fn(() => ({ disconnect: redisDisconnect })),
}));

import { VoiceTranscribeQueue } from './voice-transcribe.queue.js';
import { VoiceTranscribeWorker } from './voice-transcribe.worker.js';

/** Модульные тесты BullMQ очереди и воркера транскрибации (#1241). */
describe('VoiceTranscribeQueue и VoiceTranscribeWorker (#1241)', () => {
  const origRedis = process.env.REDIS_URL;

  afterEach(() => {
    process.env.REDIS_URL = origRedis;
    vi.clearAllMocks();
    workerHandlers.clear();
  });

  it('enqueue ставит задачу с jobId без двоеточий, enqueueRetry удаляет старый failed job', async () => {
    process.env.REDIS_URL = 'redis://127.0.0.1:6379/1';
    const logger = { setContext: vi.fn(), warn: vi.fn() };
    const queue = new VoiceTranscribeQueue(logger as never);

    await queue.enqueue('att-1', 'file-1');
    expect(queueAdd).toHaveBeenCalledWith(
      'transcribe',
      { attachmentId: 'att-1', fileId: 'file-1' },
      expect.objectContaining({ jobId: 'vtr-file-1', attempts: 3, removeOnComplete: true }),
    );

    const removeOld = vi.fn().mockResolvedValue(undefined);
    queueGetJob.mockResolvedValueOnce({ isFailed: async () => true, remove: removeOld });
    await queue.enqueueRetry('att-1', 'file-1');
    expect(removeOld).toHaveBeenCalledTimes(1);

    await queue.onModuleDestroy();
    expect(queueClose).toHaveBeenCalledTimes(1);
    expect(redisDisconnect).toHaveBeenCalledTimes(1);
  });

  it('worker вызывает processJob и переводит в failed при исчерпании попыток', async () => {
    process.env.REDIS_URL = 'redis://127.0.0.1:6379/1';
    const service = {
      processJob: vi.fn().mockResolvedValue(undefined),
      markFailedByFileId: vi.fn().mockResolvedValue(undefined),
    };
    const logger = { setContext: vi.fn(), warn: vi.fn() };
    const worker = new VoiceTranscribeWorker(service as never, logger as never);

    worker.onModuleInit();
    const processor = workerHandlers.get('__processor__') as (job: unknown) => Promise<void>;
    await processor({ data: { attachmentId: 'att-1', fileId: 'file-1' } });
    expect(service.processJob).toHaveBeenCalledWith('att-1', 'file-1');

    const onFailed = workerHandlers.get('failed')!;
    // Промежуточная попытка — не переводим в failed.
    onFailed(
      { data: { attachmentId: 'att-1', fileId: 'file-1' }, opts: { attempts: 3 }, attemptsMade: 1 },
      new Error('tmp'),
    );
    expect(service.markFailedByFileId).not.toHaveBeenCalled();

    // Последняя попытка — переводим в failed.
    onFailed(
      { data: { attachmentId: 'att-1', fileId: 'file-1' }, opts: { attempts: 3 }, attemptsMade: 3 },
      new Error('boom'),
    );
    expect(service.markFailedByFileId).toHaveBeenCalledWith('file-1');

    await worker.onModuleDestroy();
    expect(workerClose).toHaveBeenCalledTimes(1);
  });
});
