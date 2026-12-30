import { beforeEach, describe, expect, it, vi } from 'vitest';

const bullMocks = vi.hoisted(() => {
  const workerClose = vi.fn(async () => undefined);
  const workerPause = vi.fn(async () => undefined);
  const workerResume = vi.fn();
  let workerProcessor:
    | ((
        job: {
          data: unknown;
          attemptsStarted?: number;
          moveToDelayed?: (timestamp: number, token?: string) => Promise<void>;
        },
        token?: string,
      ) => Promise<void>)
    | null = null;
  const redisDisconnect = vi.fn();
  const createRedisClient = vi.fn(() => ({
    disconnect: redisDisconnect,
    status: 'ready',
  }));

  return {
    workerClose,
    workerPause,
    workerResume,
    getWorkerProcessor: () => workerProcessor,
    setWorkerProcessor: (
      fn: (
        job: {
          data: unknown;
          attemptsStarted?: number;
          moveToDelayed?: (timestamp: number, token?: string) => Promise<void>;
        },
        token?: string,
      ) => Promise<void>,
    ) => {
      workerProcessor = fn;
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
  Worker: class MockWorker {
    close = bullMocks.workerClose;
    pause = bullMocks.workerPause;
    resume = bullMocks.workerResume;
    constructor(
      _name: string,
      processor: (
        job: {
          data: unknown;
          attemptsStarted?: number;
          moveToDelayed?: (timestamp: number, token?: string) => Promise<void>;
        },
        token?: string,
      ) => Promise<void>,
    ) {
      bullMocks.setWorkerProcessor(processor);
    }
    on(): void {
      // Обработчики событий проверяются в `file-ocr.queue.test.ts`.
    }
  },
}));

vi.mock('../../../core/redis/redis-connection.js', () => ({
  createRedisClient: bullMocks.createRedisClient,
}));

import { DelayedError } from 'bullmq';

import { OcrHttpError } from '../../../core/ocr/http-rapid-ocr.provider.js';
import {
  computeOcrUnavailableDelayMs,
  extractErrorCode,
  isOcrTransientUnavailableError,
  MAX_OCR_UNAVAILABLE_DEFERRALS,
} from './file-ocr-circuit.helper.js';
import { getFileOcrConfig } from './file-ocr.config.js';
import { FileOcrWorker } from './file-ocr.worker.js';

const mockLogger = {
  setContext: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
};

describe('file-ocr-circuit и защита FileOcrWorker от шторма ECONNREFUSED/503 (#1941)', () => {
  beforeEach(() => {
    process.env.REDIS_URL = 'redis://localhost:6379';
    bullMocks.workerClose.mockClear();
    bullMocks.workerPause.mockClear();
    bullMocks.workerResume.mockClear();
    bullMocks.redisDisconnect.mockClear();
    mockLogger.warn.mockClear();
  });

  it('классификатор отличает ECONNREFUSED/503 от обрыва на файле и вычисляет экспоненциальный backoff', () => {
    const connRefused = new TypeError('fetch failed', {
      cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
    });
    const socketClosed = new TypeError('fetch failed', {
      cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }),
    });
    const dualStackUnavailable = new TypeError('fetch failed', {
      cause: new AggregateError([
        Object.assign(new Error('connect ENETUNREACH ::1'), { code: 'ENETUNREACH' }),
        Object.assign(new Error('connect ECONNREFUSED 172.19.0.3'), { code: 'ECONNREFUSED' }),
      ]),
    });
    const mixedAggregate = new TypeError('fetch failed', {
      cause: new AggregateError([
        Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
        Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }),
      ]),
    });
    const cyclic: { cause?: unknown } = {};
    cyclic.cause = cyclic;

    expect(extractErrorCode(connRefused)).toBe('ECONNREFUSED');
    expect(extractErrorCode(dualStackUnavailable)).toBe('ENETUNREACH');
    expect(extractErrorCode(cyclic)).toBeNull();
    expect(isOcrTransientUnavailableError(connRefused)).toBe(true);
    expect(isOcrTransientUnavailableError(dualStackUnavailable)).toBe(true);
    expect(isOcrTransientUnavailableError(mixedAggregate)).toBe(false);
    expect(isOcrTransientUnavailableError(new OcrHttpError(503))).toBe(true);
    expect(isOcrTransientUnavailableError(new OcrHttpError(500))).toBe(false);
    expect(isOcrTransientUnavailableError(new OcrHttpError(504))).toBe(false);
    expect(isOcrTransientUnavailableError(socketClosed)).toBe(false);

    expect(computeOcrUnavailableDelayMs(1)).toBe(5_000);
    expect(computeOcrUnavailableDelayMs(2)).toBe(10_000);
    expect(computeOcrUnavailableDelayMs(3)).toBe(20_000);
    expect(computeOcrUnavailableDelayMs(4)).toBe(30_000);
    expect(computeOcrUnavailableDelayMs(10)).toBe(30_000);
  });

  it('при ECONNREFUSED/503 ставит локальную паузу и откладывает задачу через DelayedError без сжигания попыток', async () => {
    vi.useFakeTimers();
    try {
      const connRefused = new TypeError('fetch failed', {
        cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
      });
      const service = {
        processTriage: vi.fn(async () => undefined),
        processChunk: vi.fn(),
        markFailed: vi.fn(async () => undefined),
      };
      const worker = new FileOcrWorker(getFileOcrConfig({}), service as never, mockLogger as never);
      await worker.onModuleInit();

      const processor = bullMocks.getWorkerProcessor()!;
      const moveToDelayed = vi.fn(async () => undefined);
      const chunkJob = {
        data: {
          kind: 'chunk',
          fileId: 'f-refused',
          version: 1,
          fileKind: 'image',
          pages: [1],
          sourceKind: 'chat_image',
          contentSha256: 'sha',
        },
        attemptsStarted: 1,
        moveToDelayed,
      };

      // 1-й сбой ECONNREFUSED → пауза 5 с + DelayedError.
      service.processChunk.mockRejectedValueOnce(connRefused);
      await expect(processor(chunkJob, 'tok-1')).rejects.toBeInstanceOf(DelayedError);
      expect(moveToDelayed).toHaveBeenCalledWith(expect.any(Number), 'tok-1');
      expect(bullMocks.workerPause).toHaveBeenCalledWith(true);
      expect(bullMocks.workerResume).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(5_000);
      expect(bullMocks.workerResume).toHaveBeenCalledTimes(1);

      // 2-й сбой HTTP 503 → пауза уже 10 с.
      service.processChunk.mockRejectedValueOnce(new OcrHttpError(503));
      await expect(processor(chunkJob, 'tok-2')).rejects.toBeInstanceOf(DelayedError);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(bullMocks.workerResume).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(bullMocks.workerResume).toHaveBeenCalledTimes(2);

      // Успех сбрасывает счётчик backoff.
      service.processChunk.mockResolvedValueOnce(undefined);
      await processor(chunkJob, 'tok-3');

      // Ошибка конкретного файла (other side closed) НЕ откладывается и НЕ ставит паузу.
      const socketClosed = new TypeError('fetch failed', {
        cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }),
      });
      service.processChunk.mockRejectedValueOnce(socketClosed);
      await expect(processor(chunkJob, 'tok-4')).rejects.toBe(socketClosed);
      expect(bullMocks.workerPause).toHaveBeenCalledTimes(2);

      // При исчерпании потолка отсрочек пробрасывает исходную ошибку, но паузу всё равно ставит.
      service.processChunk.mockRejectedValueOnce(connRefused);
      await expect(
        processor({ ...chunkJob, attemptsStarted: MAX_OCR_UNAVAILABLE_DEFERRALS }, 'tok-5'),
      ).rejects.toBe(connRefused);

      // onModuleDestroy отменяет таймер resume, чтобы не было вызова после остановки.
      await worker.onModuleDestroy();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(bullMocks.workerResume).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
