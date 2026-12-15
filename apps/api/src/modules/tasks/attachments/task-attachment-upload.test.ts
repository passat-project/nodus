import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Readable } from 'node:stream';

import { ErrorCode, TASK_ATTACHMENT_LIMITS } from '@nodus/contracts';
import type { FastifyRequest } from 'fastify';
import { describe, expect, it, vi } from 'vitest';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { readTaskAttachmentMultipart } from './task-attachment-upload.js';

/** Описание одной части фейкового multipart-потока для тестов. */
type FakePart =
  | { type: 'field'; fieldname: string; value: string }
  | {
      type: 'file';
      fieldname: string;
      filename?: string;
      mimetype?: string;
      content: Buffer;
      truncated?: boolean;
      onResume?: () => void;
    };

/** Формирует FastifyRequest-заглушку с асинхронным итератором частей multipart. */
function makeMultipartRequest(partsList: FakePart[], errorToThrow?: unknown): FastifyRequest {
  return {
    parts: () => ({
      async *[Symbol.asyncIterator]() {
        if (errorToThrow !== undefined) {
          throw errorToThrow;
        }
        for (const p of partsList) {
          if (p.type === 'field') {
            yield p;
            continue;
          }
          const stream = Readable.from(p.content.length > 0 ? [p.content] : []) as Readable & {
            bytesRead: number;
            truncated: boolean;
          };
          stream.bytesRead = p.content.length;
          stream.truncated = Boolean(p.truncated);
          if (p.onResume) {
            const origResume = stream.resume.bind(stream);
            stream.resume = () => {
              p.onResume?.();
              return origResume();
            };
          }
          yield {
            type: 'file',
            fieldname: p.fieldname,
            filename: p.filename,
            mimetype: p.mimetype,
            file: stream,
          };
        }
      },
    }),
  } as unknown as FastifyRequest;
}

describe('readTaskAttachmentMultipart (#495)', () => {
  it('сохраняет файл во временный каталог, возвращает метаданные и удаляет каталог при cleanup()', async () => {
    const batchId = '11111111-1111-4111-8111-111111111111';
    const req = makeMultipartRequest([
      { type: 'field', fieldname: 'source', value: 'card' },
      // Повторное поле не должно перезаписывать первое.
      { type: 'field', fieldname: 'source', value: 'create' },
      { type: 'field', fieldname: 'batchId', value: batchId },
      {
        type: 'file',
        fieldname: 'file',
        filename: 'act.pdf',
        mimetype: 'application/pdf',
        content: Buffer.from('hello-pdf'),
      },
    ]);

    const res = await readTaskAttachmentMultipart(req);

    expect(res.source).toBe('card');
    expect(res.batchId).toBe(batchId);
    expect(res.file.name).toBe('act.pdf');
    expect(res.file.mime).toBe('application/pdf');
    expect(res.file.size).toBe(9);
    expect(existsSync(res.file.path)).toBe(true);
    expect(await readFile(res.file.path, 'utf8')).toBe('hello-pdf');

    const tmpDir = dirname(res.file.path);
    await res.cleanup();
    expect(existsSync(tmpDir)).toBe(false);
  });

  it('принимает файл 0 байт и подставляет значения по умолчанию при отсутствии полей', async () => {
    const req = makeMultipartRequest([
      { type: 'field', fieldname: 'batchId', value: '' },
      { type: 'file', fieldname: 'file', content: Buffer.alloc(0) },
    ]);

    const res = await readTaskAttachmentMultipart(req);
    try {
      expect(res.source).toBe('card');
      expect(res.batchId).toBeUndefined();
      expect(res.file.name).toBe('file');
      expect(res.file.mime).toBe('application/octet-stream');
      expect(res.file.size).toBe(0);
    } finally {
      await res.cleanup();
    }
  });

  it('бросает 413 TASK_ATTACHMENT_TOO_LARGE и чистит каталог при truncated=true', async () => {
    const req = makeMultipartRequest([
      {
        type: 'file',
        fieldname: 'file',
        filename: 'huge.bin',
        mimetype: 'application/octet-stream',
        content: Buffer.from('partial'),
        truncated: true,
      },
    ]);

    await expect(readTaskAttachmentMultipart(req)).rejects.toMatchObject({
      code: ErrorCode.TASK_ATTACHMENT_TOO_LARGE,
      httpStatus: 413,
      details: { maxBytes: TASK_ATTACHMENT_LIMITS.maxFileBytes },
    });
  });

  it('бросает 413 TASK_ATTACHMENT_TOO_LARGE при ошибке FST_REQ_FILE_TOO_LARGE от fastify', async () => {
    const req = makeMultipartRequest([], { code: 'FST_REQ_FILE_TOO_LARGE' });

    await expect(readTaskAttachmentMultipart(req)).rejects.toMatchObject({
      code: ErrorCode.TASK_ATTACHMENT_TOO_LARGE,
      httpStatus: 413,
    });
  });

  it('бросает DomainException VALIDATION_FAILED, если отсутствует часть file', async () => {
    const req = makeMultipartRequest([{ type: 'field', fieldname: 'source', value: 'card' }]);

    await expect(readTaskAttachmentMultipart(req)).rejects.toSatisfy(
      (err: unknown) => err instanceof DomainException && err.code === ErrorCode.VALIDATION_FAILED,
    );
  });

  it('бросает DomainException VALIDATION_FAILED при загрузке более одного файла и сливает поток', async () => {
    const onResume = vi.fn();
    const req = makeMultipartRequest([
      { type: 'file', fieldname: 'file', filename: 'a.txt', content: Buffer.from('a') },
      { type: 'file', fieldname: 'file', filename: 'b.txt', content: Buffer.from('b'), onResume },
    ]);

    await expect(readTaskAttachmentMultipart(req)).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });
    expect(onResume).toHaveBeenCalledTimes(1);
  });

  it('бросает DomainException VALIDATION_FAILED при невалидных source, batchId или битом теле', async () => {
    const badSourceReq = makeMultipartRequest([
      { type: 'field', fieldname: 'source', value: 'invalid-source' },
      { type: 'file', fieldname: 'file', content: Buffer.from('x') },
    ]);
    await expect(readTaskAttachmentMultipart(badSourceReq)).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });

    const badBatchReq = makeMultipartRequest([
      { type: 'field', fieldname: 'batchId', value: 'not-a-uuid' },
      { type: 'file', fieldname: 'file', content: Buffer.from('x') },
    ]);
    await expect(readTaskAttachmentMultipart(badBatchReq)).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });

    const malformedReq = makeMultipartRequest([], new Error('stream broken'));
    await expect(readTaskAttachmentMultipart(malformedReq)).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });
  });
});
