import type { WriteStream } from 'node:fs';
import type { Readable } from 'node:stream';

/** Базовый потолок разбора мелкого письма (AUD-019): 30 с. */
const PARSE_TIMEOUT_MS = 30_000;
/** Верхний потолок разбора тяжёлого письма (до 114+ МБ `.eml`): 300 с. */
const PARSE_MAX_TIMEOUT_MS = 300_000;
/** Максимальное число сохраняемых вложений одного письма по умолчанию. */
export const DEFAULT_MAX_ATTACHMENTS = 200;
/** Потолок буферизации каждого тела письма (`html` и `text`), 16 млн символов. */
export const MAX_MAIL_BODY_CHARS = 16 * 1024 * 1024;
/** Защитный таймаут ожидания закрытия файловых потоков перед завершением `parse()` (мс). */
const STREAM_CLOSE_WAIT_MS = 2_000;

/**
 * Вычисляет таймаут разбора письма по размеру `.eml`:
 * - маленькие письма (≤ 7,5 МБ) — 30 с;
 * - крупные письма (114 МБ `.eml` ≈ 84 МБ PDF в base64) — до 300 с (1 с на 250 КБ).
 */
export function computeMailParseTimeoutMs(emlSizeBytes?: number): number {
  if (typeof emlSizeBytes !== 'number' || !Number.isFinite(emlSizeBytes) || emlSizeBytes <= 0) {
    return PARSE_TIMEOUT_MS;
  }
  return Math.max(
    PARSE_TIMEOUT_MS,
    Math.min(PARSE_MAX_TIMEOUT_MS, Math.ceil(emlSizeBytes / 250_000) * 1_000),
  );
}

/** Извлекает «голый» Message-ID / In-Reply-To без угловых скобок для колонки, дедупа и цепочек. */
export function messageIdOf(value: unknown): string | null {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== 'string' || raw.length === 0) return null;
  const cleaned = raw
    .trim()
    .replace(/^<+|>+$/g, '')
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}

/** Форматирует Message-ID для RFC 5322 заголовков (`In-Reply-To` / `References`) в виде `<id>`. */
export function formatMessageIdHeader(value: string): string | null {
  const bare = messageIdOf(value.replace(/[\r\n]+/g, ' '));
  if (!bare) return null;
  const safe = bare.replace(/[<> \t\r\n]+/g, '');
  return safe.length > 0 ? `<${safe}>` : null;
}

/**
 * Разбирает заголовок References (RFC 5256) в список ID без угловых скобок
 * в порядке от старых к новым.
 */
export function referencesOf(value: unknown): string[] {
  const parts = Array.isArray(value) ? value.map(String) : typeof value === 'string' ? [value] : [];
  return parts.flatMap((part) =>
    (part.match(/<([^>]+)>/g) ?? []).map((match) => match.slice(1, -1)),
  );
}

/** Извлекает email и отображаемое имя первого отправителя из структурированного заголовка From. */
export function addressOf(value: unknown): { address: string | null; name: string | null } {
  const structured = value as { value?: { address?: string; name?: string }[] } | undefined;
  const first = Array.isArray(structured?.value) ? structured?.value[0] : undefined;
  return {
    address: typeof first?.address === 'string' ? first.address.trim() || null : null,
    name: typeof first?.name === 'string' && first.name.trim() ? first.name.trim() : null,
  };
}

/** Дописывает фрагмент тела в пределах `limit`; возвращает новую строку и признак усечения. */
export function appendBounded(
  current: string,
  chunk: string,
  limit: number,
): { value: string; truncated: boolean } {
  if (chunk.length === 0) return { value: current, truncated: false };
  const remaining = limit - current.length;
  if (remaining <= 0) return { value: current, truncated: true };
  if (chunk.length > remaining) {
    return { value: current + chunk.slice(0, remaining), truncated: true };
  }
  return { value: current + chunk, truncated: false };
}

/** Ожидает закрытия (`close`) всех потоков с защитным таймаутом — исключает `EBUSY` при `rm(dir)`. */
export function waitForStreamsClosed(streams: readonly (Readable | WriteStream)[]): Promise<void> {
  const pending = streams.filter((stream) => !stream.closed);
  if (pending.length === 0) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let remaining = pending.length;
    let done = false;
    const finishWait = (): void => {
      if (done) return;
      done = true;
      clearTimeout(guard);
      resolve();
    };
    const onClose = (): void => {
      remaining -= 1;
      if (remaining <= 0) finishWait();
    };
    const guard = setTimeout(finishWait, STREAM_CLOSE_WAIT_MS);
    for (const stream of pending) {
      if (stream.closed) onClose();
      else stream.once('close', onClose);
    }
  });
}
