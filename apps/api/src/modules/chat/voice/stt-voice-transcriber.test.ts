import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';

import type { FileStorage } from '../../../core/ports/file-storage.port.js';
import type { SttProvider } from '../../../core/ports/stt-provider.port.js';
import { MAX_VOICE_BYTES } from '../messages/attachments.constants.js';
import { SttVoiceTranscriber } from './stt-voice-transcriber.js';

/** Модульные тесты адаптера `SttVoiceTranscriber` (#1241). */

function makeStt(transcribe = vi.fn()): SttProvider {
  return {
    isAvailable: () => true,
    tryAcquire: () => true,
    release: vi.fn(),
    transcribe,
    transcribeHeld: transcribe,
  };
}

describe('SttVoiceTranscriber (#1241)', () => {
  it('потоково читает файл из хранилища в Buffer и передаёт в SttProvider с расширением из MIME', async () => {
    const stt = makeStt(
      vi.fn().mockResolvedValue({
        text: 'Проверка связи',
        detectedLanguage: 'ru',
        durationMs: 245,
      }),
    );
    const storage: FileStorage = {
      save: vi.fn(),
      remove: vi.fn(),
      get: vi.fn().mockResolvedValue({
        stream: Readable.from([Buffer.from('abc'), Buffer.from('def')]),
        mime: 'audio/mp4',
        name: 'voice.m4a',
        size: 6,
      }),
    };

    const adapter = new SttVoiceTranscriber(stt, storage);
    expect(adapter.isAvailable()).toBe(true);
    const res = await adapter.transcribe({
      fileId: 'file-1',
      mime: 'audio/mp4; codecs=mp4a',
      durationMs: 12_000,
    });

    expect(res).toEqual({
      text: 'Проверка связи',
      detectedLanguage: 'ru',
      transcriptionMs: 245,
    });
    expect(stt.transcribe).toHaveBeenCalledWith({
      audio: Buffer.from('abcdef'),
      mime: 'audio/mp4; codecs=mp4a',
      filename: 'voice.m4a',
      language: 'ru',
    });
  });

  it('бросает ошибку, если файл отсутствует в хранилище', async () => {
    const stt = makeStt();
    const storage: FileStorage = {
      save: vi.fn(),
      remove: vi.fn(),
      get: vi.fn().mockResolvedValue(null),
    };

    const adapter = new SttVoiceTranscriber(stt, storage);
    await expect(
      adapter.transcribe({ fileId: 'missing', mime: 'audio/webm', durationMs: null }),
    ).rejects.toThrow(/not found/i);
  });

  it('отклоняет объект больше MAX_VOICE_BYTES до буферизации (защита от OOM)', async () => {
    const stream = Readable.from([Buffer.alloc(16)]);
    const destroySpy = vi.spyOn(stream, 'destroy');
    const stt = makeStt();
    const storage: FileStorage = {
      save: vi.fn(),
      remove: vi.fn(),
      get: vi.fn().mockResolvedValue({
        stream,
        mime: 'audio/webm',
        name: 'huge.webm',
        size: MAX_VOICE_BYTES + 1,
      }),
    };

    const adapter = new SttVoiceTranscriber(stt, storage);
    await expect(
      adapter.transcribe({ fileId: 'huge', mime: 'audio/webm', durationMs: 60_000 }),
    ).rejects.toThrow(/too large/i);
    expect(destroySpy).toHaveBeenCalled();
    expect(stt.transcribe).not.toHaveBeenCalled();
  });
});
