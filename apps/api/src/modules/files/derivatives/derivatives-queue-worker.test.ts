import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const bullMocks = vi.hoisted(() => {
  const add = vi.fn(async () => undefined);
  const getJob = vi.fn(async () => undefined as unknown);
  const queueClose = vi.fn(async () => undefined);
  const workerClose = vi.fn(async () => undefined);
  const workerCtor = vi.fn();
  const workerOn = vi.fn();
  const redisDisconnect = vi.fn();
  return { add, getJob, queueClose, workerClose, workerCtor, workerOn, redisDisconnect };
});

vi.mock('bullmq', () => ({
  Queue: class MockQueue {
    add = bullMocks.add;
    getJob = bullMocks.getJob;
    close = bullMocks.queueClose;
  },
  Worker: class MockWorker {
    constructor(name: string, processor: unknown, opts: unknown) {
      bullMocks.workerCtor(name, processor, opts);
    }
    on = bullMocks.workerOn;
    close = bullMocks.workerClose;
  },
}));

vi.mock('../../../core/redis/redis-connection.js', () => ({
  createRedisClient: vi.fn(() => ({ disconnect: bullMocks.redisDisconnect })),
}));

import { DerivativesQueue } from './derivatives.queue.js';
import { DerivativesWorker } from './derivatives.worker.js';

describe('DerivativesQueue и DerivativesWorker (#1264)', () => {
  const prevRedis = process.env.REDIS_URL;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.REDIS_URL = 'redis://localhost:6379';
  });

  afterEach(() => {
    if (prevRedis === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = prevRedis;
  });

  it('DerivativesQueue чистит failed-джоб с тем же jobId перед повторной постановкой', async () => {
    const failedJob = {
      getState: vi.fn(async () => 'failed'),
      remove: vi.fn(async () => undefined),
    };
    bullMocks.getJob.mockResolvedValueOnce(failedJob);
    const queue = new DerivativesQueue({ setContext: vi.fn(), warn: vi.fn() } as never);
    await queue.enqueuePdf('f1', 2);
    expect(failedJob.remove).toHaveBeenCalledOnce();
    expect(bullMocks.add).toHaveBeenCalledWith(
      'pdf',
      { fileId: 'f1', version: 2 },
      expect.objectContaining({ jobId: 'deriv-f1-v2' }),
    );
    await queue.onModuleDestroy();
  });

  it('DerivativesWorker не стартует при пустом GOTENBERG_URL и запускается с error-хендлером при заданном', async () => {
    const logger = { setContext: vi.fn(), warn: vi.fn() };
    const wOff = new DerivativesWorker(
      { generatePdf: vi.fn(), markFailed: vi.fn() } as never,
      { gotenbergUrl: null, pdfExtensions: [] } as never,
      logger as never,
    );
    wOff.onModuleInit();
    expect(bullMocks.workerCtor).not.toHaveBeenCalled();

    const wOn = new DerivativesWorker(
      { generatePdf: vi.fn(), markFailed: vi.fn() } as never,
      { gotenbergUrl: 'http://gotenberg:3000', pdfExtensions: ['docx'] } as never,
      logger as never,
    );
    wOn.onModuleInit();
    expect(bullMocks.workerCtor).toHaveBeenCalledOnce();
    expect(bullMocks.workerOn).toHaveBeenCalledWith('error', expect.any(Function));
    await wOff.onModuleDestroy();
    await wOn.onModuleDestroy();
  });
});
