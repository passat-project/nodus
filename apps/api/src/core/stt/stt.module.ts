import { Global, Logger, Module } from '@nestjs/common';

import { STT_PROVIDER, type SttProvider } from '../ports/stt-provider.port.js';
import { HttpOpenAiSttProvider } from './http-openai-stt.provider.js';
import { NoopSttProvider } from './noop-stt.provider.js';
import { SttLimiter } from './stt-limiter.js';

const logger = new Logger('SttModule');

/** Разбирает булевый env-флаг в стиле `z.stringbool()`. */
function isSttEnabled(raw: string | undefined): boolean {
  if (!raw) return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === 'true' || normalized === '1' || normalized === 'yes' || normalized === 'on';
}

/** Читает таймаут STT из `process.env` с безопасным фолбэком 90 секунд. */
function readTimeoutMs(raw: string | undefined): number {
  const parsed = Number(raw);
  if (Number.isFinite(parsed) && parsed >= 1_000 && parsed <= 600_000) {
    return Math.round(parsed);
  }
  return 90_000;
}

/** Возвращает безопасный origin URL для лога (без userinfo, пути и query-параметров). */
function safeSttOrigin(rawUrl: string): string {
  try {
    return new URL(rawUrl).origin;
  } catch {
    return '<invalid-url>';
  }
}

/**
 * Глобальный core-модуль распознавания речи (#1241, I10/I13):
 * собирает и экспортирует `STT_PROVIDER` (gotcha `docker-infra.md:22` — `@Global()`
 * глобализирует только `exports`). При выключенном `STT_ENABLED` выдаёт
 * `NoopSttProvider`, при включённом — `HttpOpenAiSttProvider`.
 */
@Global()
@Module({
  providers: [
    {
      provide: STT_PROVIDER,
      useFactory: (): SttProvider => {
        if (!isSttEnabled(process.env.STT_ENABLED)) {
          logger.log('Транскрибация голосовых (STT) выключена (STT_ENABLED != true)');
          return new NoopSttProvider();
        }
        const baseUrl = process.env.STT_BASE_URL?.trim() || 'http://stt:9007';
        const authToken = process.env.STT_AUTH_TOKEN?.trim() || undefined;
        const model = process.env.STT_MODEL?.trim() || 'gigaam-v3-e2e-ctc';
        const timeoutMs = readTimeoutMs(process.env.STT_TIMEOUT_MS);
        logger.log(
          `Транскрибация голосовых (STT) включена (origin=${safeSttOrigin(baseUrl)}, model=${model}, timeoutMs=${timeoutMs})`,
        );
        return new HttpOpenAiSttProvider(
          { baseUrl, authToken, model, timeoutMs },
          fetch,
          new SttLimiter(),
        );
      },
    },
  ],
  exports: [STT_PROVIDER],
})
export class SttModule {}
