import { createWriteStream } from 'node:fs';

import type { MailSourceStream } from './mail-client.port.js';
import { waitForStreamsClosed } from './mail-parser.helpers.js';

/** Таймаут бездействия потока при спулинге исходника письма с IMAP (60 с без чанков). */
export const MAIL_SPOOL_IDLE_TIMEOUT_MS = 60_000;
/** Общий потолок времени спулинга исходника письма с IMAP (300 с). */
export const MAIL_SPOOL_MAX_TIMEOUT_MS = 300_000;
/** Потолок чтения заголовков, если `expectedSize` заведомо превышает `maxBytes` (512 КБ). */
export const HEADER_PREVIEW_MAX_BYTES = 512 * 1024;

/** Разделители конца блока заголовков письма (RFC 5322 `\r\n\r\n` и Unix `\n\n`). */
const CRLF_BOUNDARY = Buffer.from('\r\n\r\n');
const LF_BOUNDARY = Buffer.from('\n\n');

/** Параметры потокового спулинга исходника письма на диск. */
export interface SpoolMailOptions {
  /** Потолок размера `.eml` в байтах (сверх — обрезаем и возвращаем `maxBytes + 1`). */
  maxBytes: number;
  /** Таймаут без прогресса `data` (мс, по умолчанию 60 с). */
  idleTimeoutMs?: number;
  /** Общий потолок времени скачивания (мс, по умолчанию 300 с). */
  maxTimeoutMs?: number;
}

/**
 * Ищет конец блока заголовков (`\r\n\r\n` или `\n\n`) с учётом стыка между предыдущим
 * хвостом `tail` (до 3 байт) и текущим `chunk`. Возвращает число байт из `chunk` вместе
 * с разделителем, либо `-1`, если граница заголовков ещё не встретилась.
 */
function findHeaderBoundary(tail: Buffer, chunk: Buffer): number {
  if (tail.length > 0 && chunk.length > 0) {
    const seam = Buffer.concat([tail, chunk.subarray(0, 3)]);
    const crlfSeam = seam.indexOf(CRLF_BOUNDARY);
    const lfSeam = seam.indexOf(LF_BOUNDARY);
    let best = -1;
    if (crlfSeam >= 0) best = crlfSeam + CRLF_BOUNDARY.length - tail.length;
    if (lfSeam >= 0) {
      const lfBytes = lfSeam + LF_BOUNDARY.length - tail.length;
      if (lfBytes > 0 && (best === -1 || lfBytes < best)) best = lfBytes;
    }
    if (best > 0) return best;
  }
  const crlfIdx = chunk.indexOf(CRLF_BOUNDARY);
  const lfIdx = chunk.indexOf(LF_BOUNDARY);
  if (crlfIdx === -1 && lfIdx === -1) return -1;
  if (crlfIdx !== -1 && (lfIdx === -1 || crlfIdx <= lfIdx)) {
    return crlfIdx + CRLF_BOUNDARY.length;
  }
  return lfIdx + LF_BOUNDARY.length;
}

/** Возвращает новый 3-байтовый хвост прочитанных заголовков без удержания ссылки на исходный чанк. */
function nextHeaderTail(tail: Buffer, chunk: Buffer): Buffer {
  if (chunk.length >= 3) {
    return Buffer.from(chunk.subarray(chunk.length - 3));
  }
  const merged = Buffer.concat([tail, chunk]);
  return merged.length > 3 ? Buffer.from(merged.subarray(merged.length - 3)) : merged;
}

/**
 * Спул исходника письма с IMAP на диск с потолком хранилища, ручным backpressure
 * и защитой от зависаний:
 * - проверяет мёртвый/завершённый поток ДО подписки (`destroyed`/`readableEnded`/`errored`);
 * - отклоняет Promise при `close` без `end` и при ошибке записи (уничтожая `content`);
 * - контролирует watchdog-таймауты (без прогресса и общий), очищаемые в `finally`;
 * - гарантированно освобождает IMAP-лок (`raw.release()`) в `finally`;
 * - при `raw.expectedSize > options.maxBytes` читает только заголовки до `\r\n\r\n` / `\n\n`
 *   (не более `HEADER_PREVIEW_MAX_BYTES`), чтобы не выкачивать сотни мегабайт ради `From`/`Subject`;
 * - возвращает `maxBytes + 1`, если `raw.expectedSize > maxBytes` или поток превысил потолок.
 */
export async function spoolMailSource(
  raw: MailSourceStream,
  path: string,
  options: SpoolMailOptions,
): Promise<number> {
  const { content } = raw;
  const idleTimeoutMs = options.idleTimeoutMs ?? MAIL_SPOOL_IDLE_TIMEOUT_MS;
  const maxTimeoutMs = options.maxTimeoutMs ?? MAIL_SPOOL_MAX_TIMEOUT_MS;
  const headerOnly = raw.expectedSize > options.maxBytes;
  const headerCapBytes = headerOnly ? Math.min(options.maxBytes, HEADER_PREVIEW_MAX_BYTES) : 0;
  let idleTimer: NodeJS.Timeout | null = null;
  let maxTimer: NodeJS.Timeout | null = null;
  const clearTimers = (): void => {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    if (maxTimer) {
      clearTimeout(maxTimer);
      maxTimer = null;
    }
  };
  try {
    if (content.errored) throw content.errored;
    if (content.destroyed || content.readableEnded) {
      throw new Error('Поток исходника письма закрыт до начала чтения');
    }
    const out = createWriteStream(path, { flags: 'wx' });
    let bytes = 0;
    let capped = false;
    let ended = false;
    let outFinished = false;
    let headerTail: Buffer = Buffer.alloc(0);
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const settle = (error?: Error): void => {
        if (settled) return;
        settled = true;
        clearTimers();
        if (error) {
          if (!content.destroyed) content.destroy();
          if (!out.destroyed) out.destroy();
          // Ждём фактического закрытия WriteStream до reject — исключает EBUSY при rm(dir).
          void waitForStreamsClosed([out]).then(() => reject(error));
        } else {
          resolve();
        }
      };
      const finishCapped = (): void => {
        capped = true;
        ended = true;
        if (idleTimer) {
          clearTimeout(idleTimer);
          idleTimer = null;
        }
        content.destroy();
        out.end();
      };
      const armIdleTimer = (): void => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(
          () => settle(new Error('Таймаут ожидания данных исходника письма (IMAP)')),
          idleTimeoutMs,
        );
      };
      maxTimer = setTimeout(
        () => settle(new Error('Превышен общий таймаут скачивания исходника письма (IMAP)')),
        maxTimeoutMs,
      );
      armIdleTimer();

      content.on('data', (chunk: Buffer) => {
        if (settled || capped) return;
        armIdleTimer();
        if (headerOnly) {
          const remaining = headerCapBytes - bytes;
          const boundaryLen = findHeaderBoundary(headerTail, chunk);
          if (boundaryLen !== -1 && boundaryLen <= remaining) {
            const slice = chunk.subarray(0, boundaryLen);
            bytes += slice.length;
            if (slice.length > 0) out.write(slice);
            finishCapped();
            return;
          }
          if (chunk.length > remaining) {
            const slice = chunk.subarray(0, Math.max(0, remaining));
            bytes += slice.length;
            if (slice.length > 0) out.write(slice);
            finishCapped();
            return;
          }
          headerTail = nextHeaderTail(headerTail, chunk);
          bytes += chunk.length;
          if (!out.write(chunk)) content.pause();
          return;
        }
        bytes += chunk.length;
        if (bytes > options.maxBytes) {
          finishCapped();
          return;
        }
        if (!out.write(chunk)) content.pause();
      });
      content.on('end', () => {
        ended = true;
        if (idleTimer) {
          clearTimeout(idleTimer);
          idleTimer = null;
        }
        if (!settled) out.end();
      });
      content.on('close', () => {
        if (!ended) settle(new Error('Поток исходника письма оборвался до завершения'));
      });
      content.on('error', (err: Error) => {
        // После превышения потолка `content.destroy()` может спровоцировать `error` от imapflow
        // до закрытия `out` — игнорируем, чтобы штатно вернуть `options.maxBytes + 1`.
        if (!capped) settle(err);
      });
      out.on('drain', () => {
        if (!settled && !capped) content.resume();
      });
      out.on('finish', () => {
        outFinished = true;
      });
      out.on('close', () => {
        if (outFinished) settle();
        else settle(new Error('Запись временного файла письма прервана'));
      });
      out.on('error', settle);
    });
    const exceeded = capped || headerOnly || bytes > options.maxBytes;
    return exceeded ? options.maxBytes + 1 : bytes;
  } finally {
    clearTimers();
    raw.release();
  }
}
