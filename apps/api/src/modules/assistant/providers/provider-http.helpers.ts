import { LlmProviderError } from './llm-provider.port.js';

/** Заголовки, которые не могут переопределяться пользовательскими настройками провайдера. */
const FORBIDDEN_CUSTOM_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'api-key',
  'x-auth-token',
  'cookie',
  'set-cookie',
  'host',
  'content-type',
  'accept',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'upgrade',
  'te',
  'trailer',
  'x-session-id',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'forwarded',
]);

/** Запрещённые управляющие символы в значениях заголовков. */
const HEADER_CONTROL_RE = /[\r\n\0]/;

/**
 * Удаляет из диагностического текста секретный ключ провайдера и типовые токены авторизации.
 */
export function redactProviderSecret(text: string, apiKey: string | null = null): string {
  let out = text;
  if (apiKey && apiKey.length >= 4) {
    out = out.split(apiKey).join('[redacted]');
  }
  out = out.replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]');
  out = out.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[redacted]');
  return out;
}

/**
 * Возвращает нормализованные пользовательские заголовки без служебных имён и управляющих символов.
 */
export function sanitizeCustomHeaders(
  headers: readonly { name: string; value: string }[],
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const header of headers) {
    const rawName = header.name.trim();
    const key = rawName.toLowerCase();
    const value = header.value.trim();
    if (!key || FORBIDDEN_CUSTOM_HEADERS.has(key)) continue;
    if (HEADER_CONTROL_RE.test(rawName) || HEADER_CONTROL_RE.test(value)) continue;
    result[rawName] = value;
  }
  return result;
}

/**
 * Потоково читает тело HTTP-ответа не более `maxBytes` байт.
 * При `throwOnLimit = true` бросает `LlmProviderError`; при `false` обрезает и отменяет чтение.
 */
export async function readBoundedText(
  response: Response,
  maxBytes: number,
  throwOnLimit: boolean,
): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let totalBytes = 0;
  let completed = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) {
        completed = true;
        break;
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        if (throwOnLimit) {
          throw new LlmProviderError(
            'provider_unavailable',
            'Ответ провайдера превысил допустимый размер',
          );
        }
        const allowed = Math.max(0, maxBytes - (totalBytes - value.byteLength));
        if (allowed > 0) {
          text += decoder.decode(value.subarray(0, allowed), { stream: false });
        }
        break;
      }
      text += decoder.decode(value, { stream: true });
    }
    return completed ? text + decoder.decode() : text;
  } finally {
    if (!completed) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/**
 * Формирует безопасную нормализованную ошибку провайдера по HTTP-статусу без возврата сырого тела апстрима.
 */
export function normalizedProviderError(status: number): LlmProviderError {
  if (status === 401 || status === 403) {
    return new LlmProviderError('provider_auth', `Ключ провайдера отклонён (${status})`, status);
  }
  if (status === 429) {
    return new LlmProviderError(
      'provider_rate_limited',
      `Провайдер ограничил частоту запросов (${status})`,
      status,
    );
  }
  if (status >= 500) {
    return new LlmProviderError('provider_unavailable', `Провайдер недоступен (${status})`, status);
  }
  return new LlmProviderError('provider_error', `Ошибка провайдера (${status})`, status);
}
