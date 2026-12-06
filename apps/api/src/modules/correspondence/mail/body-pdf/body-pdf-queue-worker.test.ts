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
import { BODY_PDF_QUEUE, LetterBodyPdfQueue } from './letter-body-pdf.queue.js';
import {
  BODY_PDF_SOURCE_CAP_BYTES,
  LetterBodyPdfService,
  replaceCidReferences,
} from './letter-body-pdf.service.js';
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
    worker.onModuleInit();
    await poll.onModuleInit();
    expect(bullMocks.workerCtor).not.toHaveBeenCalled();

    delete process.env.NODUS_WORKERS_DISABLED;
    worker.onModuleInit();
    await poll.onModuleInit();
    expect(bullMocks.workerCtor).toHaveBeenCalledTimes(2);
    expect(bullMocks.workerCtor).toHaveBeenCalledWith(
      BODY_PDF_QUEUE,
      expect.any(Function),
      expect.objectContaining({ concurrency: 1, lockDuration: 90_000 }),
    );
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
    disabledWorker.onModuleInit();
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

  it('LetterBodyPdfWorker запускает backfill асинхронно и прерывает цикл при onModuleDestroy', async () => {
    let resolveBacklog!: (ids: string[]) => void;
    const backlogPromise = new Promise<string[]>((resolve) => {
      resolveBacklog = resolve;
    });
    const enqueued: string[] = [];
    let releaseFirstEnqueue!: () => void;
    const enqueue = vi.fn(async (letterId: string) => {
      enqueued.push(letterId);
      if (enqueued.length === 1) {
        await new Promise<void>((resolve) => {
          releaseFirstEnqueue = resolve;
        });
      }
    });
    const worker = new LetterBodyPdfWorker(
      {
        isAvailable: true,
        convert: vi.fn(),
        markIssue: vi.fn(),
        backlogLetterIds: vi.fn(() => backlogPromise),
      } as never,
      { enqueue } as never,
      { setContext: vi.fn(), info: vi.fn(), warn: vi.fn() } as never,
    );

    // onModuleInit завершается мгновенно, не ожидая backlogPromise.
    worker.onModuleInit();
    expect(enqueue).not.toHaveBeenCalled();

    // После ответа backlog ставится первое письмо; onModuleDestroy ставит closing=true и прерывает цикл.
    resolveBacklog(['l-1', 'l-2', 'l-3']);
    await vi.waitFor(() => expect(enqueued).toEqual(['l-1']));
    const destroyPromise = worker.onModuleDestroy();
    releaseFirstEnqueue();
    await destroyPromise;
    await Promise.resolve();
    expect(enqueued).toEqual(['l-1']);
  });

  it('replaceCidReferences заменяет cid:/CID:/Cid: за один O(N)-проход с точной границей токена', () => {
    const map = new Map([
      ['img1', 'img-0.png'],
      ['logo@x', 'img-2.png'],
    ]);
    // cid:img10 отсутствует в карте — префикс img1 НЕ должен его портить!
    const input =
      '<img src="CID:logo@x"><img src="cid:img10"><img src="Cid:img1"><div style="background:url(cid:logo@x)">';
    expect(replaceCidReferences(input, map)).toBe(
      '<img src="img-2.png"><img src="cid:img10"><img src="img-0.png"><div style="background:url(img-2.png)">',
    );
    // При пустой карте или отсутствии совпадений возвращает исходную строку.
    expect(replaceCidReferences('<p>plain</p>', map)).toBe('<p>plain</p>');
    expect(replaceCidReferences('<img src="cid:img1">', new Map())).toBe('<img src="cid:img1">');
  });

  it('backlogLetterIds фильтрует файлы > BODY_PDF_SOURCE_CAP_BYTES батчами через порт files.refs (I3)', async () => {
    const candidates = [
      { letterId: 'l-ok', bodyFileId: 'f-ok' },
      { letterId: 'l-huge', bodyFileId: 'f-huge' },
      { letterId: 'l-missing-meta', bodyFileId: 'f-missing' },
      ...Array.from({ length: 205 }, (_, i) => ({
        letterId: `l-extra-${i}`,
        bodyFileId: `f-extra-${i}`,
      })),
    ];
    const bodyPdfBacklog = vi.fn(async () => candidates);
    const refs = vi.fn(async (ids: readonly string[]) =>
      ids
        .filter((id) => id !== 'f-missing')
        .map((id) => ({
          id,
          name: 'body.html',
          mime: 'text/html',
          size: id === 'f-huge' ? BODY_PDF_SOURCE_CAP_BYTES + 1 : 1024,
        })),
    );
    const update = vi.fn(async () => undefined);
    const lock = vi.fn(async () => undefined);
    const hasBodyPdf = vi.fn(async () => false);
    const service = new LetterBodyPdfService(
      { bodyPdfBacklog, update, lock, hasBodyPdf } as never,
      { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) } as never,
      { emit: vi.fn() } as never,
      {} as never,
      { refs } as never,
      { available: true } as never,
      { setContext: vi.fn(), info: vi.fn(), warn: vi.fn() } as never,
    );
    const ids = await service.backlogLetterIds();
    expect(bodyPdfBacklog).toHaveBeenCalledWith();
    // 208 кандидатов → 2 батча по 200 (200 + 8) в порт FileObjectReader; слишком крупное письмо помечается `mailBodyPdfIssue: true`.
    expect(refs).toHaveBeenCalledTimes(2);
    expect(update).toHaveBeenCalledWith({}, 'l-huge', { mailBodyPdfIssue: true });
    expect(ids).toContain('l-ok');
    expect(ids).toContain('l-missing-meta');
    expect(ids).not.toContain('l-huge');
    expect(ids).toHaveLength(207);
  });
});
