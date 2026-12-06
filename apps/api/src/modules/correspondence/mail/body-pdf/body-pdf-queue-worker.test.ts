import { Readable } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const bullMocks = vi.hoisted(() => {
  const add = vi.fn(async () => undefined);
  const getJob = vi.fn(async () => undefined as unknown);
  const upsertJobScheduler = vi.fn(async () => undefined);
  const queueClose = vi.fn(async () => undefined);
  const workerClose = vi.fn(async () => undefined);
  const workerCtor = vi.fn();
  const workerOn = vi.fn();
  const redisDisconnect = vi.fn();
  return {
    add,
    getJob,
    upsertJobScheduler,
    queueClose,
    workerClose,
    workerCtor,
    workerOn,
    redisDisconnect,
  };
});

vi.mock('bullmq', () => ({
  Queue: class MockQueue {
    add = bullMocks.add;
    getJob = bullMocks.getJob;
    upsertJobScheduler = bullMocks.upsertJobScheduler;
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

vi.mock('../../../../core/redis/redis-connection.js', () => ({
  createRedisClient: vi.fn(() => ({ disconnect: bullMocks.redisDisconnect })),
}));

vi.mock('../../../core/redis/redis-connection.js', () => ({
  createRedisClient: vi.fn(() => ({ disconnect: bullMocks.redisDisconnect })),
}));

import { MailPollJob } from '../mail-poll.job.js';
import { LetterBodyPdfQueue } from './letter-body-pdf.queue.js';
import { LetterBodyPdfService } from './letter-body-pdf.service.js';
import { LetterBodyPdfWorker } from './letter-body-pdf.worker.js';

describe('Очередь и воркеры почты: prepareJobIdForEnqueue и NODUS_WORKERS_DISABLED (#1264)', () => {
  const prevRedis = process.env.REDIS_URL;
  const prevDisabled = process.env.NODUS_WORKERS_DISABLED;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.REDIS_URL = 'redis://localhost:6379';
    delete process.env.NODUS_WORKERS_DISABLED;
  });

  afterEach(() => {
    if (prevRedis === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = prevRedis;
    if (prevDisabled === undefined) delete process.env.NODUS_WORKERS_DISABLED;
    else process.env.NODUS_WORKERS_DISABLED = prevDisabled;
  });

  it('LetterBodyPdfQueue удаляет failed-джоб с тем же jobId перед повторной постановкой', async () => {
    const failedJob = {
      getState: vi.fn(async () => 'failed'),
      remove: vi.fn(async () => undefined),
    };
    bullMocks.getJob.mockResolvedValueOnce(failedJob);
    const queue = new LetterBodyPdfQueue({ setContext: vi.fn(), warn: vi.fn() } as never);
    await queue.enqueue('letter-1');
    expect(failedJob.remove).toHaveBeenCalledOnce();
    expect(bullMocks.add).toHaveBeenCalledWith(
      'body-pdf',
      { letterId: 'letter-1' },
      expect.objectContaining({ jobId: 'letter-body-pdf-letter-1' }),
    );
    await queue.onModuleDestroy();
  });

  it('LetterBodyPdfWorker и MailPollJob уважают NODUS_WORKERS_DISABLED и вешают error-хендлер', async () => {
    const logger = { setContext: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const worker = new LetterBodyPdfWorker(
      {
        isAvailable: true,
        convert: vi.fn(),
        markIssue: vi.fn(),
        backlogLetterIds: vi.fn(async () => []),
      } as never,
      { enqueue: vi.fn() } as never,
      logger as never,
    );
    const poll = new MailPollJob(
      { sync: vi.fn(async () => undefined) } as never,
      { pollMinutes: 10 } as never,
      logger as never,
    );

    process.env.NODUS_WORKERS_DISABLED = '1';
    await worker.onModuleInit();
    await poll.onModuleInit();
    expect(bullMocks.workerCtor).not.toHaveBeenCalled();

    delete process.env.NODUS_WORKERS_DISABLED;
    await worker.onModuleInit();
    await poll.onModuleInit();
    expect(bullMocks.workerCtor).toHaveBeenCalledTimes(2);
    expect(bullMocks.workerOn).toHaveBeenCalledWith('error', expect.any(Function));
    await worker.onModuleDestroy();
    await poll.onModuleDestroy();

    // Без Gotenberg (isAvailable = false) воркер не поднимается даже без NODUS_WORKERS_DISABLED (#1264).
    bullMocks.workerCtor.mockClear();
    const disabledWorker = new LetterBodyPdfWorker(
      {
        isAvailable: false,
        convert: vi.fn(),
        markIssue: vi.fn(),
        backlogLetterIds: vi.fn(),
      } as never,
      { enqueue: vi.fn() } as never,
      logger as never,
    );
    await disabledWorker.onModuleInit();
    expect(bullMocks.workerCtor).not.toHaveBeenCalled();
  });

  it('LetterBodyPdfService.convert отменяет вставку и удаляет файл, если письмо удалили во время рендера (#1264)', async () => {
    const remove = vi.fn(async () => undefined);
    const repo = {
      findDetailById: vi
        .fn()
        .mockResolvedValueOnce({
          id: 'l1',
          deletedAt: null,
          mailParseIssue: false,
          mailBodyPdfIssue: false,
          confidential: false,
        })
        .mockResolvedValueOnce({
          id: 'l1',
          deletedAt: new Date(),
          mailParseIssue: false,
          mailBodyPdfIssue: false,
          confidential: false,
        }),
      attachments: vi.fn(async () => [
        { fileId: 'f-body', role: 'body', inline: false, contentId: null, sortOrder: 0 },
      ]),
      lock: vi.fn(async () => undefined),
      hasBodyPdf: vi.fn(async () => false),
      addBodyPdf: vi.fn(async () => undefined),
    };
    const service = new LetterBodyPdfService(
      repo as never,
      { run: async (fn: (tx: unknown) => Promise<void>) => fn({}) } as never,
      { emit: vi.fn() } as never,
      {
        get: vi.fn(async () => ({
          stream: Readable.from([Buffer.from('plain text')]),
          mime: 'text/plain',
          name: 'body.txt',
          size: 10,
        })),
        save: vi.fn(async () => ({ fileId: 'f-pdf' })),
        remove,
      } as never,
      { refs: vi.fn(async () => [{ id: 'f-body', mime: 'text/plain', size: 10 }]) } as never,
      { available: true, htmlToPdf: vi.fn(async () => Buffer.from('%PDF-1.4')) } as never,
      { setContext: vi.fn(), info: vi.fn(), warn: vi.fn() } as never,
    );

    expect(service.isAvailable).toBe(true);
    expect(await service.convert('l1')).toBe('skipped');
    expect(repo.addBodyPdf).not.toHaveBeenCalled();
    expect(remove).toHaveBeenCalledWith(['f-pdf']);
  });
});
