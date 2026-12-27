import { Readable } from 'node:stream';
import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { lastValueFrom, Observable, of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { IdempotencyInterceptor } from './idempotency.interceptor.js';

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

const KEY = 'key-mp-1918';

describe('IdempotencyInterceptor: multipart limits, abort и premature close (#1918)', () => {
  let redis: ReturnType<typeof createRedis>;
  let interceptor: IdempotencyInterceptor;

  beforeEach(() => {
    redis = createRedis();
    const logger = { setContext: vi.fn(), warn: vi.fn(), error: vi.fn() };
    interceptor = new IdempotencyInterceptor(redis as never, logger as never);
  });

  it('сохраняет limits из request.parts(options) и передаёт их на мультифайловый replay', async () => {
    const capturedReplayOptions: unknown[] = [];
    function makeMultiFileContext(files: Array<{ name: string; content: string }>) {
      const reply = {
        statusCode: 201,
        status: vi.fn().mockReturnThis(),
        header: vi.fn().mockReturnThis(),
      };
      const request = {
        method: 'POST',
        url: '/api/v1/correspondence/letters',
        headers: {
          'idempotency-key': KEY,
          'content-type': 'multipart/form-data; boundary=----Multi',
        },
        body: undefined,
        isMultipart: () => true,
        parts: (options?: { limits?: { files?: number; parts?: number } }) => {
          capturedReplayOptions.push(options);
          const maxFiles = options?.limits?.files ?? 1;
          async function* gen() {
            let count = 0;
            for (const f of files) {
              count += 1;
              if (count > maxFiles) throw new Error('FST_FILES_LIMIT');
              yield {
                type: 'file',
                fieldname: 'files',
                filename: f.name,
                mimetype: 'text/plain',
                file: Object.assign(Readable.from([Buffer.from(f.content)]), {
                  truncated: false,
                  bytesRead: f.content.length,
                }),
              };
            }
          }
          return gen();
        },
      };
      const context = {
        switchToHttp: () => ({ getRequest: () => request, getResponse: () => reply }),
      } as unknown as ExecutionContext;
      return { context, request, reply };
    }

    const twoFiles = [
      { name: 'a.txt', content: 'AAA' },
      { name: 'b.txt', content: 'BBB' },
    ];
    const first = makeMultiFileContext(twoFiles);
    const handler: CallHandler = {
      handle: () =>
        new Observable((sub) => {
          void (async () => {
            for await (const part of first.request.parts({ limits: { files: 20, parts: 28 } })) {
              if (part.type === 'file' && part.file) {
                for await (const _chunk of part.file) {
                  void _chunk;
                }
              }
            }
            sub.next({ id: 'letter-1' });
            sub.complete();
          })();
        }),
    };
    expect(await lastValueFrom(await interceptor.intercept(first.context, handler))).toEqual({
      id: 'letter-1',
    });

    const stored = redis._pipeline.set.mock.calls[0]![1] as string;
    expect(JSON.parse(stored)).toMatchObject({ multipartLimits: { files: 20, parts: 28 } });
    redis.get.mockResolvedValue(stored);

    const replay = makeMultiFileContext(twoFiles);
    expect(
      await lastValueFrom(
        await interceptor.intercept(replay.context, { handle: () => of({ id: 'dup' }) }),
      ),
    ).toEqual({ id: 'letter-1' });
    expect(capturedReplayOptions.at(-1)).toEqual({ limits: { files: 20, parts: 28 } });
  });

  it('закрывает origFile при досрочном throw потребителя и не роняет процесс при обрыве origFile', async () => {
    const origFile = new Readable({
      read() {
        this.push(Buffer.from('chunk-1'));
      },
    });
    const unpipeSpy = vi.spyOn(origFile, 'unpipe');
    const request = {
      method: 'POST',
      url: '/api/v1/chat/attachments',
      headers: {
        'idempotency-key': KEY,
        'content-type': 'multipart/form-data; boundary=----Abort',
      },
      body: undefined,
      isMultipart: () => true,
      parts: () => {
        async function* gen() {
          yield {
            type: 'file',
            fieldname: 'file',
            filename: 'abort.bin',
            mimetype: 'application/octet-stream',
            file: origFile,
          };
        }
        return gen();
      },
    };
    const reply = {
      statusCode: 201,
      status: vi.fn().mockReturnThis(),
      header: vi.fn().mockReturnThis(),
    };
    const context = {
      switchToHttp: () => ({ getRequest: () => request, getResponse: () => reply }),
    } as unknown as ExecutionContext;

    const abortHandler: CallHandler = {
      handle: () =>
        new Observable((sub) => {
          void (async () => {
            try {
              for await (const part of request.parts()) {
                if (part.type === 'file' && part.file) {
                  for await (const _chunk of part.file) {
                    void _chunk;
                    throw new Error('FILE_SIZE_MISMATCH');
                  }
                }
              }
            } catch (err) {
              sub.error(err);
            }
          })();
        }),
    };
    await expect(lastValueFrom(await interceptor.intercept(context, abortHandler))).rejects.toThrow(
      'FILE_SIZE_MISMATCH',
    );
    expect(unpipeSpy).toHaveBeenCalled();
    expect(origFile.destroyed).toBe(true);

    const brokenOrig = new Readable({ read() {} });
    brokenOrig.on('error', () => undefined);
    const req2 = {
      ...request,
      parts: () => {
        async function* gen() {
          yield {
            type: 'file',
            fieldname: 'file',
            filename: 'broken.bin',
            mimetype: 'application/octet-stream',
            file: brokenOrig,
          };
        }
        return gen();
      },
    };
    const ctx2 = {
      switchToHttp: () => ({ getRequest: () => req2, getResponse: () => reply }),
    } as unknown as ExecutionContext;
    const earlyFailHandler: CallHandler = {
      handle: () =>
        new Observable((sub) => {
          void (async () => {
            for await (const part of req2.parts()) {
              if (part.type === 'file' && part.file) {
                part.file.resume();
                brokenOrig.destroy(new Error('Premature close'));
              }
            }
            sub.error(new Error('VALIDATION_FAILED'));
          })();
        }),
    };
    await expect(
      lastValueFrom(await interceptor.intercept(ctx2, earlyFailHandler)),
    ).rejects.toThrow('VALIDATION_FAILED');
  });
});
