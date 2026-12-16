import { Readable } from 'node:stream';
import type { MultipartFile } from '@fastify/multipart';
import type { FastifyRequest } from 'fastify';
import { ErrorCode } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { AssistantVoiceController } from './assistant-voice.controller.js';
import type { AssistantVoiceService } from './assistant-voice.service.js';

/** Проводка контроллера голосового ввода ассистента (#1300). */

function requestWithVoice(): FastifyRequest {
  const file = {
    type: 'file',
    fieldname: 'file',
    filename: 'voice.webm',
    encoding: '7bit',
    mimetype: 'audio/webm;codecs=opus',
    file: Readable.from([Buffer.from('abc')]),
  } as unknown as MultipartFile;
  return {
    parts: () =>
      (async function* () {
        yield { type: 'field', fieldname: 'durationMs', value: '1500' } as const;
        yield file;
      })(),
  } as unknown as FastifyRequest;
}

describe('AssistantVoiceController (#1300)', () => {
  it('отдаёт аудио и метаданные в сервис, возвращает текст', async () => {
    const transcribe = vi.fn(async () => ({ text: 'Готово' }));
    const releaseUpload = vi.fn();
    const controller = new AssistantVoiceController({
      isAvailable: () => true,
      tryAcquireUpload: () => true,
      releaseUpload,
      transcribe,
    } as unknown as AssistantVoiceService);

    await expect(controller.transcribe(requestWithVoice())).resolves.toEqual({ text: 'Готово' });
    expect(transcribe).toHaveBeenCalledWith({
      audio: Buffer.from('abc'),
      mime: 'audio/webm',
      filename: 'voice.webm',
      durationMs: 1500,
    });
    expect(releaseUpload).toHaveBeenCalledTimes(1);
  });

  it('при выключенном STT отвечает 503, не читая аудио', async () => {
    const transcribe = vi.fn();
    const controller = new AssistantVoiceController({
      isAvailable: () => false,
      transcribe,
    } as unknown as AssistantVoiceService);

    await expect(controller.transcribe(requestWithVoice())).rejects.toMatchObject({
      code: ErrorCode.ASSISTANT_STT_UNAVAILABLE,
      httpStatus: 503,
    });
    expect(transcribe).not.toHaveBeenCalled();
  });

  it('при занятых слотах приёма отвечает 429 до чтения аудио', async () => {
    const transcribe = vi.fn();
    const releaseUpload = vi.fn();
    const controller = new AssistantVoiceController({
      isAvailable: () => true,
      tryAcquireUpload: () => false,
      releaseUpload,
      transcribe,
    } as unknown as AssistantVoiceService);

    await expect(controller.transcribe(requestWithVoice())).rejects.toMatchObject({
      code: ErrorCode.RATE_LIMITED,
      httpStatus: 429,
    });
    expect(transcribe).not.toHaveBeenCalled();
    expect(releaseUpload).not.toHaveBeenCalled();
  });
});
