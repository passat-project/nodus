import { ASSISTANT_VOICE_LIMITS, ErrorCode } from '@nodus/contracts';
import type { PinoLogger } from 'nestjs-pino';
import { describe, expect, it, vi } from 'vitest';

import { DomainException } from '../../../core/errors/domain-exception.js';
import type { SttProvider } from '../../../core/ports/stt-provider.port.js';
import type { AudioDurationProbe, AudioDurationProbeResult } from './audio-duration-probe.js';
import { AssistantVoiceService } from './assistant-voice.service.js';

/** Модульные тесты распознавания голосового запроса ассистента (#1300). */

function makeProvider(overrides: Partial<SttProvider> = {}): SttProvider {
  return {
    isAvailable: () => true,
    tryAcquire: () => true,
    release: vi.fn(),
    // Чат-путь провайдера в этих тестах не вызывается: сервис идёт через
    // transcribeHeld после tryAcquire сервиса.
    transcribe: vi.fn(),
    transcribeHeld: vi.fn(async () => ({
      text: 'Поставь задачу на завтра',
      detectedLanguage: 'ru',
      durationMs: 42,
    })),
    ...overrides,
  };
}

function makeProbe(
  result: AudioDurationProbeResult = { status: 'ok', durationMs: 1_200 },
): AudioDurationProbe {
  return {
    probeMs: vi.fn(async () => result),
  } as unknown as AudioDurationProbe;
}

function makeService(provider: SttProvider, probe = makeProbe()): AssistantVoiceService {
  const logger = {
    setContext: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  } as unknown as PinoLogger;
  return new AssistantVoiceService(provider, probe, logger);
}

const INPUT = {
  audio: Buffer.from('audio'),
  mime: 'audio/webm',
  filename: 'voice.webm',
  durationMs: 1_200,
};

describe('AssistantVoiceService (#1300)', () => {
  it('возвращает текст провайдера и передаёт язык ru, освобождая GPU-слот', async () => {
    const provider = makeProvider();
    const service = makeService(provider);
    const result = await service.transcribe(INPUT);
    expect(result).toEqual({ text: 'Поставь задачу на завтра' });
    expect(provider.transcribeHeld).toHaveBeenCalledWith({
      audio: INPUT.audio,
      mime: 'audio/webm',
      filename: 'voice.webm',
      language: 'ru',
    });
    expect(provider.release).toHaveBeenCalledTimes(1);
  });

  it('возвращает пустой текст как есть — тишину решает интерфейс', async () => {
    const provider = makeProvider({
      transcribeHeld: vi.fn(async () => ({ text: '', durationMs: 12 })),
    });
    await expect(makeService(provider).transcribe(INPUT)).resolves.toEqual({ text: '' });
  });

  it('отклоняет запись длиннее 5 минут по фактической длительности', async () => {
    const provider = makeProvider();
    const probe = makeProbe({
      status: 'ok',
      durationMs: ASSISTANT_VOICE_LIMITS.maxDurationMs + 3_000,
    });
    await expect(makeService(provider, probe).transcribe(INPUT)).rejects.toMatchObject({
      code: ErrorCode.ASSISTANT_VOICE_TOO_LONG,
      httpStatus: 422,
    } satisfies Partial<DomainException>);
    expect(provider.transcribeHeld).not.toHaveBeenCalled();
    expect(provider.release).not.toHaveBeenCalled();
  });

  it('нечитаемый контейнер отклоняет 422 без вызова STT (fail-closed)', async () => {
    const provider = makeProvider();
    const probe = makeProbe({ status: 'invalid' });
    await expect(makeService(provider, probe).transcribe(INPUT)).rejects.toMatchObject({
      code: ErrorCode.ASSISTANT_VOICE_UNREADABLE,
      httpStatus: 422,
    } satisfies Partial<DomainException>);
    expect(provider.transcribeHeld).not.toHaveBeenCalled();
    expect(provider.release).not.toHaveBeenCalled();
  });

  it('если ffprobe недоступен на dev-хосте — не блокирует запись', async () => {
    const provider = makeProvider();
    const probe = makeProbe({ status: 'unavailable' });
    await expect(makeService(provider, probe).transcribe(INPUT)).resolves.toEqual({
      text: 'Поставь задачу на завтра',
    });
  });

  it('WebM без записанной длительности (MediaRecorder) пропускает к STT по лимиту размера', async () => {
    const provider = makeProvider();
    const probe = makeProbe({ status: 'duration_unknown' });
    await expect(makeService(provider, probe).transcribe(INPUT)).resolves.toEqual({
      text: 'Поставь задачу на завтра',
    });
    expect(provider.transcribeHeld).toHaveBeenCalledTimes(1);
  });

  it('занятый GPU-слот отвечает 429 после проверки длительности, без STT', async () => {
    const provider = makeProvider({ tryAcquire: () => false });
    const probe = makeProbe();
    await expect(makeService(provider, probe).transcribe(INPUT)).rejects.toMatchObject({
      code: ErrorCode.RATE_LIMITED,
      httpStatus: 429,
    } satisfies Partial<DomainException>);
    expect(probe.probeMs).toHaveBeenCalledTimes(1);
    expect(provider.transcribeHeld).not.toHaveBeenCalled();
    expect(provider.release).not.toHaveBeenCalled();
  });

  it('отвечает 503, когда профиль STT выключен, и не тратит ffprobe', async () => {
    const provider = makeProvider({ isAvailable: () => false });
    const probe = makeProbe();
    await expect(makeService(provider, probe).transcribe(INPUT)).rejects.toMatchObject({
      code: ErrorCode.ASSISTANT_STT_UNAVAILABLE,
      httpStatus: 503,
    } satisfies Partial<DomainException>);
    expect(provider.transcribeHeld).not.toHaveBeenCalled();
    expect(probe.probeMs).not.toHaveBeenCalled();
  });

  it('превращает сбой провайдера в доменный 502 без утечки текста', async () => {
    const provider = makeProvider({
      transcribeHeld: vi.fn(async () => {
        throw new Error('STT server responded with HTTP 500');
      }),
    });
    await expect(makeService(provider).transcribe(INPUT)).rejects.toMatchObject({
      code: ErrorCode.ASSISTANT_STT_FAILED,
      httpStatus: 502,
    } satisfies Partial<DomainException>);
    expect(provider.release).toHaveBeenCalledTimes(1);
  });
});
