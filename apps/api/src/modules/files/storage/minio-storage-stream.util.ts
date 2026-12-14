import type * as Minio from 'minio';
import { createHash, type Hash } from 'node:crypto';
import { Transform, type Readable } from 'node:stream';
import { ErrorCode } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { EMPTY_CONTENT_SHA256 } from './blob-key.util.js';

/** Размер части multipart-загрузки S3 (5 МиБ — минимум S3, снижает пик RAM SDK в 12.8×, #1504). */
export const SILO_MULTIPART_PART_SIZE = 5 * 1024 * 1024;

/** S3-коды ошибок, означающие несовпадение длины тела запроса, а не сбой инфраструктуры. */
const S3_SIZE_MISMATCH_CODES = new Set([
  'IncompleteBody',
  'EntityTooSmall',
  'EntityTooLarge',
  'XMinioContentLengthMismatch',
]);

/** Создаёт доменную ошибку несовпадения заявленного и фактического размера. */
export function sizeMismatchError(declared: number, streamed: number): DomainException {
  return new DomainException(
    ErrorCode.FILE_SIZE_MISMATCH,
    'Streamed bytes do not match declared size',
    { declared, streamed },
  );
}

/** Проверяет, сигнализирует ли ошибка S3/SDK именно о расхождении размера тела. */
export function isS3SizeMismatchError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = 'code' in error && typeof error.code === 'string' ? error.code : '';
  if (S3_SIZE_MISMATCH_CODES.has(code)) return true;
  const msg = 'message' in error && typeof error.message === 'string' ? error.message : '';
  return /content[- ]length|incomplete body|size mismatch/i.test(msg);
}

/**
 * Записывает пустой (`size === 0`) поток: сначала проверяет отсутствие байтов в `content`
 * (minio@8 не читает stream при `size === 0`), затем кладёт `Buffer.alloc(0)` в SILO.
 */
export async function putZeroSizeStream(
  client: Minio.Client,
  bucket: string,
  key: string,
  mime: string,
  content: Readable,
  computeHash: boolean,
): Promise<{ etag: string | null; bytes: number; sha256?: string }> {
  let bytes = 0;
  for await (const raw of content) {
    const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as Uint8Array);
    bytes += chunk.length;
    if (bytes > 0) {
      content.resume();
      throw sizeMismatchError(0, bytes);
    }
  }
  const info = await client.putObject(bucket, key, Buffer.alloc(0), 0, { 'Content-Type': mime });
  return {
    etag: info.etag ?? null,
    bytes: 0,
    ...(computeHash ? { sha256: EMPTY_CONTENT_SHA256 } : {}),
  };
}

/**
 * Безопасная потоковая запись в `minio@8`:
 * - вешает обязательный `error`-слушатель на `Transform` (устраняет `uncaughtException` в `uploadStream`
 *   при `body.pipe(chunkier).on('error', reject)` на файлах > `partSize`);
 * - прерывает ожидание `putObject` через `Promise.race` при переполнении (`bytes > size`), обрыве
 *   источника (`error`) или преждевременном `close`, не допуская вечного зависания;
 * - гарантированно снимает слушатели, отсоединяет и разрушает `Transform` в `finally`.
 */
export async function putCheckedStream(opts: {
  client: Minio.Client;
  bucket: string;
  key: string;
  size: number;
  mime: string;
  content: Readable;
  computeHash: boolean;
  onCleanupError: (key: string) => Promise<void>;
}): Promise<{ etag: string | null; bytes: number; sha256?: string }> {
  const { client, bucket, key, size, mime, content, computeHash, onCleanupError } = opts;
  if (size === 0) {
    return putZeroSizeStream(client, bucket, key, mime, content, computeHash);
  }

  let bytes = 0;
  let streamEnded = false;
  let sizeOverflow = false;
  let streamError: Error | null = null;
  let settled = false;
  let putSettled = false;
  let rejectStream!: (err: Error) => void;
  const isMultipart = size > SILO_MULTIPART_PART_SIZE;
  const hash: Hash | null = computeHash ? createHash('sha256') : null;

  const streamFailPromise = new Promise<never>((_resolve, reject) => {
    rejectStream = reject;
  });
  const failStream = (err: Error) => {
    if (settled) return;
    settled = true;
    rejectStream(err);
  };

  // Для <= 5 MiB (readAsBuffer) destroy(err) обрывает putObject ДО HTTP PUT; для > 5 MiB (uploadStream)
  // закрываем counter.end() без необработанного 'error' на body (minio вешает listener только на chunkier).
  const terminateCounter = (target: Transform, err: Error) => {
    content.unpipe(target);
    failStream(err);
    if (isMultipart) {
      if (!target.writableEnded) target.end();
    } else if (!target.destroyed) {
      target.destroy(err);
    }
  };

  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > size) {
        sizeOverflow = true;
        // Дренируем источник, чтобы `@fastify/multipart` не завис в ожидании EOF.
        content.unpipe(counter);
        content.resume();
        terminateCounter(counter, sizeMismatchError(size, bytes));
        callback();
        return;
      }
      hash?.update(chunk);
      callback(null, chunk);
    },
    flush(callback) {
      streamEnded = true;
      callback();
    },
  });

  // Никогда не оставляем Transform без обработчика 'error' (защита от uncaughtException).
  counter.on('error', (err) => failStream(err));

  const onSourceError = (err: Error) => {
    streamError = err;
    terminateCounter(counter, err);
  };
  const onSourceClose = () => {
    if (!content.readableEnded && !streamEnded && !sizeOverflow && streamError === null) {
      const err = new Error('Upload source stream closed prematurely');
      streamError = err;
      terminateCounter(counter, err);
    }
  };
  content.on('error', onSourceError);
  content.on('close', onSourceClose);

  const counted = content.pipe(counter);
  const putPromise = client.putObject(bucket, key, counted, size, { 'Content-Type': mime });
  // Подавляем вторичный unhandledRejection и отслеживаем settlement фонового putObject.
  const putDone = putPromise.then(
    () => {
      putSettled = true;
    },
    () => {
      putSettled = true;
    },
  );

  try {
    const info = await Promise.race([putPromise, streamFailPromise]);
    if (bytes !== size) {
      throw sizeMismatchError(size, bytes);
    }
    return {
      etag: info.etag ?? null,
      bytes,
      ...(hash ? { sha256: hash.digest('hex') } : {}),
    };
  } catch (error) {
    await onCleanupError(key);
    // Если фоновый putObject (initiateNewMultipartUpload / completeMultipartUpload) завершится позже,
    // повторно снимаем поздно созданный uploadId / объект, не оставляя сирот до ночного sweeper.
    if (!putSettled) {
      void putDone.then(() => onCleanupError(key)).catch(() => undefined);
    }
    if (error instanceof DomainException) throw error;
    const mismatch =
      sizeOverflow ||
      streamError !== null ||
      (streamEnded && bytes !== size) ||
      (bytes !== size && isS3SizeMismatchError(error));
    if (mismatch) throw sizeMismatchError(size, bytes);
    throw error;
  } finally {
    settled = true;
    content.off('error', onSourceError);
    content.off('close', onSourceClose);
    content.unpipe(counter);
    if (!counter.destroyed) {
      if (putSettled || !isMultipart) {
        counter.destroy();
      } else {
        // Не разрушаем counter до settlement multipart uploadStream: поздний pipe(chunkier)
        // должен получить EOF (end) и освободить память V8.
        void putDone.finally(() => {
          if (!counter.destroyed) counter.destroy();
        });
      }
    }
    if (!content.readableEnded && !content.destroyed) content.resume();
  }
}

/**
 * Проверяет массив ошибок S3 `DeleteObjects`, который `minio@8.0.7` возвращает вместо throw:
 * поддерживает и runtime-форму `{ Code, Message, Key }`, и d.ts-форму `{ Error: { Code, ... } }`.
 * Игнорирует `NoSuchKey`; при наличии любых других ошибок бросает исключение.
 */
export function assertRemoveObjectsSucceeded(results: unknown): void {
  if (!Array.isArray(results) || results.length === 0) return;
  const failures: string[] = [];
  for (const entry of results) {
    if (!entry || typeof entry !== 'object') continue;
    const raw =
      'Error' in entry && entry.Error && typeof entry.Error === 'object'
        ? (entry.Error as { Code?: string; Message?: string; Key?: string })
        : (entry as { Code?: string; Message?: string; Key?: string });
    const code = raw.Code ?? '';
    if (code === 'NoSuchKey') continue;
    if (code || raw.Message || raw.Key) {
      failures.push(`${raw.Key ?? 'unknown'}:${code || raw.Message || 'DeleteError'}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `SILO removeObjects failed for ${failures.length} object(s): ${failures.slice(0, 5).join(', ')}`,
    );
  }
}
