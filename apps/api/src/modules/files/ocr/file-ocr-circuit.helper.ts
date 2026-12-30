import { OcrHttpError } from '../../../core/ocr/http-rapid-ocr.provider.js';

/** Базовая пауза воркера при временной недоступности `nodus_ocr` (мс, #1941). */
export const OCR_UNAVAILABLE_BASE_DELAY_MS = 5_000;
/** Максимальная пауза воркера при затяжной недоступности `nodus_ocr` (мс, #1941). */
export const OCR_UNAVAILABLE_MAX_DELAY_MS = 30_000;
/** Потолок отсрочек одной задачи без расхода `attemptsMade` (~10 мин подряд, #1941). */
export const MAX_OCR_UNAVAILABLE_DEFERRALS = 20;

/**
 * Системные коды Node.js, означающие, что сервис `nodus_ocr` физически не принимает
 * соединения (старт/перезапуск контейнера, DNS), а НЕ падение на конкретном файле.
 * `ECONNRESET` / `UND_ERR_SOCKET` («other side closed») намеренно не включены:
 * обрыв в середине запроса может быть вызван файлом-убийцей и обязан расходовать попытки.
 */
const TRANSIENT_UNAVAILABLE_CODES = new Set([
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EAI_AGAIN',
]);

/** Извлекает системный код ошибки (например `ECONNREFUSED`) из самой ошибки, `cause` или `AggregateError.errors` (до глубины 4). */
export function extractErrorCode(
  error: unknown,
  depth = 0,
  visited = new Set<unknown>(),
): string | null {
  if (depth >= 4 || !error || typeof error !== 'object' || visited.has(error)) {
    return null;
  }
  visited.add(error);
  const code = (error as { code?: unknown }).code;
  if (typeof code === 'string' && code.length > 0) {
    return code;
  }
  const nestedErrors = (error as { errors?: unknown }).errors;
  if (Array.isArray(nestedErrors)) {
    for (const item of nestedErrors) {
      const nestedCode = extractErrorCode(item, depth + 1, visited);
      if (nestedCode !== null) return nestedCode;
    }
  }
  return extractErrorCode((error as { cause?: unknown }).cause, depth + 1, visited);
}

/** Проверяет, что ошибка (включая `AggregateError` dual-stack IPv6+IPv4 в Node 20+) целиком состоит из кодов недоступности сервиса. */
function isTransientNetworkError(error: unknown, depth = 0, visited = new Set<unknown>()): boolean {
  if (depth >= 4 || !error || typeof error !== 'object' || visited.has(error)) {
    return false;
  }
  visited.add(error);
  const code = (error as { code?: unknown }).code;
  if (typeof code === 'string' && code.length > 0) {
    return TRANSIENT_UNAVAILABLE_CODES.has(code);
  }
  const nestedErrors = (error as { errors?: unknown }).errors;
  if (Array.isArray(nestedErrors) && nestedErrors.length > 0) {
    return nestedErrors.every((item) => isTransientNetworkError(item, depth + 1, visited));
  }
  return isTransientNetworkError((error as { cause?: unknown }).cause, depth + 1, visited);
}

/**
 * Определяет, что ошибка вызвана временной недоступностью контейнера `nodus_ocr`
 * (`ECONNREFUSED`, `ENOTFOUND`, `EHOSTUNREACH`, `HTTP 503`, вкл. dual-stack `AggregateError`),
 * а не дефектом самого файла (#1941).
 */
export function isOcrTransientUnavailableError(error: unknown): boolean {
  if (error instanceof OcrHttpError && error.status === 503) {
    return true;
  }
  if (
    error instanceof Error &&
    error.name === 'OcrHttpError' &&
    (error as { status?: unknown }).status === 503
  ) {
    return true;
  }
  return isTransientNetworkError(error);
}

/** Вычисляет экспоненциальную задержку паузы воркера (`5 → 10 → 20 → 30 с`, #1941). */
export function computeOcrUnavailableDelayMs(consecutiveFailures: number): number {
  const step = Math.max(1, Math.trunc(consecutiveFailures));
  const raw = OCR_UNAVAILABLE_BASE_DELAY_MS * 2 ** Math.min(step - 1, 10);
  return Math.min(raw, OCR_UNAVAILABLE_MAX_DELAY_MS);
}
