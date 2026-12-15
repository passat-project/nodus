// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ASSISTANT_VOICE_LIMITS, ErrorCode } from '@nodus/contracts';

const { mockUpload } = vi.hoisted(() => ({ mockUpload: vi.fn() }));

vi.mock('../../../shared/api-client.js', () => ({
  apiUpload: mockUpload,
  ApiError: class ApiError extends Error {
    constructor(
      readonly code: string,
      message: string,
      readonly status: number,
    ) {
      super(message);
      this.name = 'ApiError';
    }
  },
}));

import { transcribeAssistantVoice } from './assistant-voice-api.js';

/** Тесты клиента распознавания голосового запроса ассистента (#1300). */

function makeFile(type = 'audio/webm', bytes = 8): File {
  return new File([new Uint8Array(bytes)], 'voice.webm', { type });
}

describe('transcribeAssistantVoice (#1300)', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('отправляет durationMs до файла и возвращает обрезанный текст', async () => {
    mockUpload.mockResolvedValue({ text: '  Поставь задачу  ' });

    await expect(transcribeAssistantVoice(makeFile(), 1_200)).resolves.toBe('Поставь задачу');

    const [path, form, options] = mockUpload.mock.calls[0] as [
      string,
      FormData,
      { mswBypassIfLive?: string; signal?: AbortSignal },
    ];
    expect(path).toBe('/assistant/transcribe');
    expect(form).toBeInstanceOf(FormData);
    expect(options).toEqual(
      expect.objectContaining({ mswBypassIfLive: 'assistant', signal: expect.any(AbortSignal) }),
    );
    const entries = [...form.entries()];
    expect(entries[0]?.[0]).toBe('durationMs');
    expect(entries[0]?.[1]).toBe('1200');
    expect(entries[1]?.[0]).toBe('file');
  });

  it('отклоняет MIME вне белого списка до отправки', async () => {
    await expect(transcribeAssistantVoice(makeFile('audio/flac'), 1_000)).rejects.toMatchObject({
      code: ErrorCode.ASSISTANT_VOICE_UNSUPPORTED,
      status: 415,
    });
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it('отклоняет запись длиннее лимита до отправки с кодом 5 минут', async () => {
    await expect(
      transcribeAssistantVoice(makeFile(), ASSISTANT_VOICE_LIMITS.maxDurationMs + 1),
    ).rejects.toMatchObject({
      code: ErrorCode.ASSISTANT_VOICE_TOO_LONG,
      status: 422,
    });
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it('пробрасывает сетевую ошибку наверх — её показывает хост', async () => {
    mockUpload.mockRejectedValue(new Error('network'));
    await expect(transcribeAssistantVoice(makeFile(), 1_000)).rejects.toThrow('network');
  });

  it('связывает внешний сигнал отмены с таймаутом запроса', async () => {
    mockUpload.mockResolvedValue({ text: 'готово' });
    const controller = new AbortController();

    await transcribeAssistantVoice(makeFile(), 1_000, controller.signal);

    const options = mockUpload.mock.calls[0]?.[2] as { signal?: AbortSignal };
    expect(options.signal?.aborted).toBe(false);
    controller.abort();
    expect(options.signal?.aborted).toBe(true);
  });
});
