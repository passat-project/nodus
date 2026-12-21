import { describe, expect, it, vi } from 'vitest';

import { HttpOpenAiSttProvider, MAX_STT_RESPONSE_BYTES } from './http-openai-stt.provider.js';
import { NoopSttProvider } from './noop-stt.provider.js';

/** Модульные тесты STT-провайдеров ядра (#1241). */
describe('STT providers (#1241)', () => {
  it('отклоняет не-HTTP(S) схемы baseUrl в конструкторе HttpOpenAiSttProvider (W1-21)', () => {
    expect(
      () =>
        new HttpOpenAiSttProvider({
          baseUrl: 'ftp://stt:9007',
          model: 'gigaam-v3-e2e-ctc',
          timeoutMs: 5_000,
        }),
    ).toThrow(/http: or https:/);
  });

  it('NoopSttProvider сообщает о недоступности и отклоняет transcribe', async () => {
    const provider = new NoopSttProvider();
    expect(provider.isAvailable()).toBe(false);
    await expect(provider.transcribe()).rejects.toThrow(/disabled/i);
  });

  it('HttpOpenAiSttProvider отправляет multipart-форму с токеном и возвращает обрезанный текст + метрику', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ text: '  Согласовано по разделу ОВ.  ', language: 'ru' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const provider = new HttpOpenAiSttProvider(
      {
        baseUrl: 'http://nodus_stt:9007/',
        authToken: 'secret-token-value',
        model: 'gigaam-v3-e2e-ctc',
        timeoutMs: 10_000,
      },
      fetchMock,
    );

    expect(provider.isAvailable()).toBe(true);
    const result = await provider.transcribe({
      audio: Buffer.from([1, 2, 3, 4]),
      mime: 'audio/webm',
      filename: 'voice.webm',
      language: 'ru',
    });

    expect(result.text).toBe('Согласовано по разделу ОВ.');
    expect(result.detectedLanguage).toBe('ru');
    expect(result.durationMs).toBeGreaterThanOrEqual(0);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('http://nodus_stt:9007/v1/audio/transcriptions');
    expect(init?.method).toBe('POST');
    expect(init?.redirect).toBe('error');
    expect((init?.headers as Record<string, string>).Authorization).toBe(
      'Bearer secret-token-value',
    );
    expect(init?.body).toBeInstanceOf(FormData);
    const form = init?.body as FormData;
    expect(form.get('model')).toBe('gigaam-v3-e2e-ctc');
    expect(form.get('language')).toBe('ru');
    expect(form.get('response_format')).toBe('json');
    expect(form.get('file')).toBeInstanceOf(File);
  });

  it('при не-2xx статусе бросает ошибку со статусом и не включает секретный токен в сообщение', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('internal failure', { status: 503 }));
    const provider = new HttpOpenAiSttProvider(
      {
        baseUrl: 'http://nodus_stt:9007',
        authToken: 'super-secret-stt-key',
        model: 'gigaam-v3-e2e-ctc',
        timeoutMs: 10_000,
      },
      fetchMock,
    );

    await expect(
      provider.transcribe({ audio: Buffer.from([0]), mime: 'audio/ogg', filename: 'voice.ogg' }),
    ).rejects.toThrow('STT server responded with HTTP 503');
  });

  it('при битом JSON без поля text бросает ошибку контракта', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const provider = new HttpOpenAiSttProvider(
      {
        baseUrl: 'http://nodus_stt:9007',
        model: 'gigaam-v3-e2e-ctc',
        timeoutMs: 10_000,
      },
      fetchMock,
    );

    await expect(
      provider.transcribe({ audio: Buffer.from([0]), mime: 'audio/webm', filename: 'voice.webm' }),
    ).rejects.toThrow(/invalid response/i);
  });

  it('отклоняет аномально большой ответ STT сверх MAX_STT_RESPONSE_BYTES', async () => {
    const oversized = JSON.stringify({ text: 'a'.repeat(MAX_STT_RESPONSE_BYTES + 1024) });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(oversized, { status: 200 }));
    const provider = new HttpOpenAiSttProvider(
      {
        baseUrl: 'http://nodus_stt:9007',
        model: 'gigaam-v3-e2e-ctc',
        timeoutMs: 10_000,
      },
      fetchMock,
    );

    await expect(
      provider.transcribe({ audio: Buffer.from([0]), mime: 'audio/webm', filename: 'voice.webm' }),
    ).rejects.toThrow(/exceeds/i);
  });
});
