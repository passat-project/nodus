import { Inject, Injectable } from '@nestjs/common';
import {
  ASSISTANT_VOICE_LIMITS,
  ErrorCode,
  type AssistantTranscriptionResponse,
} from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { STT_PROVIDER, type SttProvider } from '../../../core/ports/stt-provider.port.js';
import { SttLimiter } from '../../../core/stt/stt-limiter.js';
import { AudioDurationProbe } from './audio-duration-probe.js';

/**
 * Распознавание голосового запроса ассистента (#1300) через общий
 * self-hosted STT-порт (#1241). Аудио приходит уже в памяти; провайдер
 * может быть выключен профилем `ai-stt` — тогда честный 503.
 */
@Injectable()
export class AssistantVoiceService {
  /** Приём аудио ограничен отдельно от GPU-слота: медленная загрузка не держит GPU. */
  private readonly uploadLimiter = new SttLimiter(2);

  constructor(
    @Inject(STT_PROVIDER) private readonly stt: SttProvider,
    private readonly durationProbe: AudioDurationProbe,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(AssistantVoiceService.name);
  }

  isAvailable(): boolean {
    return this.stt.isAvailable();
  }

  tryAcquireUpload(): boolean {
    return this.uploadLimiter.tryAcquire();
  }

  releaseUpload(): void {
    this.uploadLimiter.release();
  }

  async transcribe(input: {
    audio: Buffer;
    mime: string;
    filename: string;
    durationMs: number;
  }): Promise<AssistantTranscriptionResponse> {
    if (!this.stt.isAvailable()) {
      throw new DomainException(
        ErrorCode.ASSISTANT_STT_UNAVAILABLE,
        'Speech recognition is disabled',
        undefined,
        503,
      );
    }
    // Клиентское durationMs — только подсказка: длительность по контейнеру.
    // Проверка контейнера не занимает GPU-слот: он берётся только на инференс.
    const probe = await this.durationProbe.probeMs(input.audio, input.filename);
    if (probe.status === 'invalid') {
      throw new DomainException(
        ErrorCode.ASSISTANT_VOICE_UNREADABLE,
        'Audio container could not be read',
        undefined,
        422,
      );
    }
    // duration_unknown (WebM Chromium MediaRecorder без EBML Duration) не
    // отклоняем: контейнер прочитан, аудиопоток есть, дальше держит жёсткий
    // лимит размера 12 МБ и серверный таймаут STT — как в чате (#1172).
    if (probe.status === 'ok' && probe.durationMs > ASSISTANT_VOICE_LIMITS.maxDurationMs + 2_000) {
      throw new DomainException(
        ErrorCode.ASSISTANT_VOICE_TOO_LONG,
        'Audio exceeds duration limit',
        {
          actualDurationMs: probe.durationMs,
          maxDurationMs: ASSISTANT_VOICE_LIMITS.maxDurationMs,
        },
        422,
      );
    }
    // Общий GPU-слот (чат + ассистент) — только вокруг вызова STT.
    if (!this.stt.tryAcquire()) {
      throw new DomainException(
        ErrorCode.RATE_LIMITED,
        'Speech recognition is busy',
        undefined,
        429,
      );
    }
    try {
      const result = await this.stt.transcribeHeld({
        audio: input.audio,
        mime: input.mime,
        filename: input.filename,
        language: 'ru',
      });
      this.logger.info(
        { audioMs: input.durationMs, sttMs: result.durationMs, chars: result.text.length },
        'assistant voice transcribe',
      );
      return { text: result.text };
    } catch (error) {
      // В лог — только механизм, без аудио и текста (приватность запроса).
      this.logger.warn(
        { err: error instanceof Error ? error.message : 'unknown' },
        'assistant voice transcribe failed',
      );
      throw new DomainException(
        ErrorCode.ASSISTANT_STT_FAILED,
        'Speech recognition failed',
        undefined,
        502,
      );
    } finally {
      this.stt.release();
    }
  }
}
