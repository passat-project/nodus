import { Readable } from 'node:stream';
import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { lastValueFrom, Observable, of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { DomainException } from '../errors/domain-exception.js';
import { IdempotencyInterceptor } from './idempotency.interceptor.js';

function createContext(options: {
  method?: string;
  url?: string;
  body?: unknown;
  key?: string;
  statusCode?: number;
}) {
  const reply = {
    statusCode: options.statusCode ?? 201,
    status: vi.fn().mockReturnThis(),
    header: vi.fn().mockReturnThis(),
  };
  const context = {
    switchToHttp: () => ({
      getRequest: () => ({
        method: options.method ?? 'POST',
        url: options.url ?? '/api/v1/tasks',
        headers: options.key ? { 'idempotency-key': options.key } : {},
        body: options.body === undefined ? { title: 'Задача' } : options.body,
      }),
      getResponse: () => reply,
    }),
  } as unknown as ExecutionContext;
  return { context, reply };
}

function createRedis() {
  const pipeline = {
    set: vi.fn().mockReturnThis(),
    eval: vi.fn().mockReturnThis(),
    exec: vi.fn().mockResolvedValue([]),
  };
  return {
    status: 'ready',
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue('OK'),
    expire: vi.fn().mockResolvedValue(1),
    eval: vi.fn().mockResolvedValue(1),
    pipeline: vi.fn().mockReturnValue(pipeline),
    _pipeline: pipeline,
  };
}

const KEY = 'key-1918';
const BODY = { title: 'Задача' };

describe('IdempotencyInterceptor: query, multipart и статус 204 (#1918)', () => {
  let redis: ReturnType<typeof createRedis>;
  let interceptor: IdempotencyInterceptor;

  beforeEach(() => {
    redis = createRedis();
    const logger = { setContext: vi.fn(), warn: vi.fn(), error: vi.fn() };
    interceptor = new IdempotencyInterceptor(redis as never, logger as never);
  });

  it('W3-02-4: сохраняет и воспроизводит фактический HTTP-статус 204 No Content при replay', async () => {
    const first = createContext({
      method: 'DELETE',
      url: '/api/v1/chat/conversations/c1/messages/m1',
      key: KEY,
      body: null,
      statusCode: 204,
    });
    expect(
      await lastValueFrom(
        await interceptor.intercept(first.context, { handle: () => of(undefined) }),
      ),
    ).toBeUndefined();

    const stored = redis._pipeline.set.mock.calls[0]![1] as string;
    expect(JSON.parse(stored)).toMatchObject({ statusCode: 204 });

    redis.get.mockResolvedValue(stored);
    const replayCtx = createContext({
      method: 'DELETE',
      url: '/api/v1/chat/conversations/c1/messages/m1',
      key: KEY,
      body: null,
      statusCode: 200,
    });
    const handle = vi.fn(() => of({ shouldNotRun: true }));
    expect(
      await lastValueFrom(await interceptor.intercept(replayCtx.context, { handle })),
    ).toBeUndefined();
    expect(replayCtx.reply.status).toHaveBeenCalledWith(204);
    expect(replayCtx.reply.header).toHaveBeenCalledWith('Idempotent-Replay', 'true');
    expect(handle).not.toHaveBeenCalled();
  });

  it('W3-02-3: учитывает query-параметры в хэше — разные query дают 409 CONFLICT', async () => {
    const first = createContext({ url: '/api/v1/tasks?scope=a&flag=1', key: KEY, body: BODY });
    await lastValueFrom(
      await interceptor.intercept(first.context, { handle: () => of({ id: 't1' }) }),
    );
    const stored = redis._pipeline.set.mock.calls[0]![1] as string;
    redis.get.mockResolvedValue(stored);

    const sameOrderIndependent = createContext({
      url: '/api/v1/tasks?flag=1&scope=a',
      key: KEY,
      body: BODY,
    });
    expect(
      await lastValueFrom(
        await interceptor.intercept(sameOrderIndependent.context, {
          handle: () => of({ id: 'x' }),
        }),
      ),
    ).toEqual({ id: 't1' });

    const differentQuery = createContext({
      url: '/api/v1/tasks?scope=b&flag=1',
      key: KEY,
      body: BODY,
    });
    await expect(
      interceptor.intercept(differentQuery.context, { handle: () => of({}) }),
    ).rejects.toSatisfy(
      (error: unknown) => error instanceof DomainException && error.code === ErrorCode.CONFLICT,
    );
  });

  it('W3-02-3: потоково хэширует multipart — повтор того же файла даёт replay, другого файла → 409 CONFLICT', async () => {
    function makeMultipartContext(filename: string, content: string) {
      const reply = {
        statusCode: 201,
        status: vi.fn().mockReturnThis(),
        header: vi.fn().mockReturnThis(),
      };
      const request = {
        method: 'POST',
        url: '/api/v1/chat/attachments',
        headers: {
          'idempotency-key': KEY,
          'content-type': 'multipart/form-data; boundary=----TestBoundary',
        },
        body: undefined,
        isMultipart: () => true,
        parts: () => {
          async function* gen() {
            yield { type: 'field', fieldname: 'size', value: String(content.length) };
            yield {
              type: 'file',
              fieldname: 'file',
              filename,
              mimetype: 'text/plain',
              file: Object.assign(Readable.from([Buffer.from(content)]), {
                truncated: false,
                bytesRead: content.length,
              }),
            };
          }
          return gen();
        },
      };
      const context = {
        switchToHttp: () => ({
          getRequest: () => request,
          getResponse: () => reply,
        }),
      } as unknown as ExecutionContext;
      return { context, request, reply };
    }

    const first = makeMultipartContext('first-w3023.txt', 'hello-first');
    const receivedBytes: Buffer[] = [];
    const uploadHandler: CallHandler = {
      handle: () =>
        new Observable((sub) => {
          void (async () => {
            for await (const part of first.request.parts()) {
              if (part.type === 'file' && part.file) {
                for await (const chunk of part.file) {
                  receivedBytes.push(Buffer.from(chunk as Buffer));
                }
              }
            }
            sub.next({ id: 'att-1', name: 'first-w3023.txt' });
            sub.complete();
          })();
        }),
    };
    const firstRes = await lastValueFrom(await interceptor.intercept(first.context, uploadHandler));
    expect(firstRes).toEqual({ id: 'att-1', name: 'first-w3023.txt' });
    expect(Buffer.concat(receivedBytes).toString('utf8')).toBe('hello-first');

    const stored = redis._pipeline.set.mock.calls[0]![1] as string;
    redis.get.mockResolvedValue(stored);

    const sameFile = makeMultipartContext('first-w3023.txt', 'hello-first');
    const replayRes = await lastValueFrom(
      await interceptor.intercept(sameFile.context, { handle: () => of({ id: 'should-not-run' }) }),
    );
    expect(replayRes).toEqual({ id: 'att-1', name: 'first-w3023.txt' });
    expect(sameFile.reply.header).toHaveBeenCalledWith('Idempotent-Replay', 'true');

    const otherFile = makeMultipartContext('second-w3023.txt', 'hello-second');
    await expect(
      interceptor.intercept(otherFile.context, { handle: () => of({}) }),
    ).rejects.toSatisfy(
      (error: unknown) => error instanceof DomainException && error.code === ErrorCode.CONFLICT,
    );
  });
});
