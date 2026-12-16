import { Readable } from 'node:stream';
import type { MultipartFile } from '@fastify/multipart';
import type { FastifyRequest } from 'fastify';
import { ASSISTANT_VOICE_LIMITS, ErrorCode } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { readVoiceFile, readVoiceMultipart, voiceFileName } from './assistant-voice.multipart.js';

/** Тесты multipart-разбора голосового ввода ассистента (#1300). */

function makeFile(
  overrides: {
    file?: Readable;
    filename?: string;
    mimetype?: string;
  } = {},
): MultipartFile {
  return {
    type: 'file',
    fieldname: 'file',
    filename: overrides.filename ?? 'voice.webm',
    encoding: '7bit',
    mimetype: overrides.mimetype ?? 'audio/webm',
    file: overrides.file ?? Readable.from([]),
  } as unknown as MultipartFile;
}

function requestWith(parts: Array<Record<string, unknown> | MultipartFile>): FastifyRequest {
  return {
    parts: () =>
      (async function* () {
        for (const part of parts) yield part;
      })(),
  } as unknown as FastifyRequest;
}

describe('readVoiceMultipart', () => {
  it('читает durationMs до файла и возвращает file-часть', async () => {
    const file = makeFile({ file: Readable.from([Buffer.from('abc')]) });
    const request = requestWith([{ type: 'field', fieldname: 'durationMs', value: '1200' }, file]);
    const parsed = await readVoiceMultipart(request);
    expect(parsed.durationMs).toBe(1200);
    expect(parsed.mime).toBe('audio/webm');
    expect(parsed.file).toBe(file);
  });

  it('ограничивает размер file-части на уровне multipart', async () => {
    const parts = vi.fn(() =>
      (async function* () {
        yield { type: 'field', fieldname: 'durationMs', value: '1200' } as const;
        yield makeFile({ file: Readable.from([Buffer.from('abc')]) });
      })(),
    );
    const request = { parts } as unknown as FastifyRequest;
    await readVoiceMultipart(request);
    expect(parts).toHaveBeenCalledWith({
      limits: { fileSize: ASSISTANT_VOICE_LIMITS.maxBytes },
    });
  });

  it('отклоняет отсутствие durationMs до чтения файла', async () => {
    const file = makeFile({ file: Readable.from([Buffer.from('abc')]) });
    await expect(readVoiceMultipart(requestWith([file]))).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    } satisfies Partial<DomainException>);
  });

  it('отклоняет MIME вне белого списка с 415', async () => {
    const file = makeFile({
      mimetype: 'audio/flac',
      file: Readable.from([Buffer.from('abc')]),
    });
    const request = requestWith([{ type: 'field', fieldname: 'durationMs', value: '1200' }, file]);
    await expect(readVoiceMultipart(request)).rejects.toMatchObject({
      code: ErrorCode.ASSISTANT_VOICE_UNSUPPORTED,
      httpStatus: 415,
    } satisfies Partial<DomainException>);
  });
});

describe('readVoiceFile', () => {
  it('собирает поток в Buffer', async () => {
    const file = makeFile({ file: Readable.from([Buffer.from('ab'), Buffer.from('cd')]) });
    await expect(readVoiceFile(file)).resolves.toEqual(Buffer.from('abcd'));
  });

  it('останавливает запись на лимите размера', async () => {
    const file = makeFile({
      file: Readable.from([Buffer.alloc(ASSISTANT_VOICE_LIMITS.maxBytes + 1)]),
    });
    await expect(readVoiceFile(file)).rejects.toMatchObject({
      code: ErrorCode.ASSISTANT_VOICE_TOO_LARGE,
      httpStatus: 413,
    } satisfies Partial<DomainException>);
  });

  it('отклоняет обрезанный busboy-поток (truncated=true)', async () => {
    const stream = Readable.from([Buffer.from('abc')]) as Readable & { truncated?: boolean };
    stream.truncated = true;
    await expect(readVoiceFile(makeFile({ file: stream }))).rejects.toMatchObject({
      code: ErrorCode.ASSISTANT_VOICE_TOO_LARGE,
      httpStatus: 413,
    } satisfies Partial<DomainException>);
  });

  it('обрыв потока не выдаёт себя за «слишком большую запись»', async () => {
    const broken = new Readable({
      read() {
        this.destroy(Object.assign(new Error('boom'), { code: 'ECONNRESET' }));
      },
    });
    await expect(readVoiceFile(makeFile({ file: broken }))).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
      httpStatus: 400,
    } satisfies Partial<DomainException>);
  });
});

describe('voiceFileName', () => {
  it('строит имя по проверенному MIME, не доверяя клиентскому имени', () => {
    expect(voiceFileName('audio/webm')).toBe('voice.webm');
    expect(voiceFileName('audio/mp4')).toBe('voice.m4a');
    expect(voiceFileName('audio/x-m4a')).toBe('voice.m4a');
    expect(voiceFileName('audio/ogg')).toBe('voice.ogg');
    expect(voiceFileName('audio/webm;codecs=opus')).toBe('voice.webm');
  });
});
