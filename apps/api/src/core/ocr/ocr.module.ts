import { Global, Logger, Module } from '@nestjs/common';

import { OCR_PROVIDER, type OcrProvider } from '../ports/ocr-provider.port.js';
import { HttpRapidOcrProvider } from './http-rapid-ocr.provider.js';
import { NoopOcrProvider } from './noop-ocr.provider.js';

const logger = new Logger('OcrModule');

/** Дефолтный внутренний адрес локального OCR-контейнера `nodus_ocr`. */
const DEFAULT_OCR_BASE_URL = 'http://ocr:9008';
/** Дефолтный таймаут HTTP-запроса пачки OCR (3 минуты). */
const DEFAULT_OCR_TIMEOUT_MS = 180_000;

/** Парсит булевый флаг включения OCR из `process.env.OCR_ENABLED`. */
function isOcrEnabled(raw: string | undefined): boolean {
  if (!raw) return false;
  return ['1', 'true', 'yes', 'on'].includes(raw.trim().toLowerCase());
}

/** Парсит таймаут OCR с защитой от невалидных значений. */
function parseTimeoutMs(raw: string | undefined): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 5_000 || num > 600_000) return DEFAULT_OCR_TIMEOUT_MS;
  return Math.trunc(num);
}

/** Маскирует возможные userinfo/query в URL перед записью в стартовый лог. */
function safeUrlOrigin(rawUrl: string): string {
  try {
    return new URL(rawUrl).origin;
  } catch {
    return '<invalid-url>';
  }
}

/**
 * Глобальный core-модуль локального OCR (#1246, I10/I13):
 * регистрирует реализацию `OCR_PROVIDER` (`HttpRapidOcrProvider` при
 * `OCR_ENABLED=true`, иначе `NoopOcrProvider` без каких-либо сетевых вызовов).
 */
@Global()
@Module({
  providers: [
    {
      provide: OCR_PROVIDER,
      useFactory: (): OcrProvider => {
        if (!isOcrEnabled(process.env.OCR_ENABLED)) {
          logger.log('OCR отключён (OCR_ENABLED != true) — используется NoopOcrProvider');
          return new NoopOcrProvider();
        }
        const baseUrl = process.env.OCR_BASE_URL?.trim() || DEFAULT_OCR_BASE_URL;
        const authToken = process.env.OCR_AUTH_TOKEN?.trim() || undefined;
        const timeoutMs = parseTimeoutMs(process.env.OCR_TIMEOUT_MS);
        logger.log(
          `OCR включён (origin=${safeUrlOrigin(baseUrl)}, timeoutMs=${timeoutMs}, auth=${Boolean(authToken)})`,
        );
        return new HttpRapidOcrProvider({ baseUrl, authToken, timeoutMs });
      },
    },
  ],
  exports: [OCR_PROVIDER],
})
export class OcrModule {}
