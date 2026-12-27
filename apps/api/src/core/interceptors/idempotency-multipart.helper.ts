import { StreamableFile } from '@nestjs/common';
import { createHash, type Hash } from 'node:crypto';
import { Transform } from 'node:stream';
import type { FastifyRequest } from 'fastify';
import { ErrorCode } from '@nodus/contracts';

import { DomainException } from '../errors/domain-exception.js';
import { sha256Hex, stableStringify } from './stable-stringify.js';

/** Минимальный интерфейс части `@fastify/multipart` (без прямой зависимости core от плагина). */
interface MultipartPartLike {
  type: 'file' | 'field';
  fieldname: string;
  filename?: string;
  mimetype?: string;
  value?: unknown;
  file?: NodeJS.ReadableStream & {
    truncated?: boolean;
    bytesRead?: number;
    readableEnded?: boolean;
    destroyed?: boolean;
    resume: () => void;
    destroy?: (error?: Error) => void;
    unpipe?: (dest?: NodeJS.WritableStream) => void;
    pipe: <T extends NodeJS.WritableStream>(dest: T) => T;
    on: (event: string, listener: (...args: unknown[]) => void) => unknown;
  };
}

/** Снимок числовых лимитов `options.limits` из `request.parts(options)` для мультифайлового replay (#1918). */
export interface MultipartLimitsSnapshot {
  fileSize?: number;
  files?: number;
  fields?: number;
  parts?: number;
}

/** Расширение запроса Fastify методами `@fastify/multipart`. */
type MultipartRequestLike = FastifyRequest & {
  isMultipart?: () => boolean;
  parts?: (options?: unknown) => AsyncIterableIterator<MultipartPartLike>;
};

/** Трекер потокового хэширования multipart-запроса во время исполнения оригинального хендлера (#1918). */
export interface MultipartHashTracker {
  /** Возвращает финальный SHA-256 хэш, число частей и лимиты (или `null`, если `parts()` не вызывался). */
  finalize(): {
    bodyHash: string;
    partsCount: number;
    completed: boolean;
    limits?: MultipartLimitsSnapshot;
  } | null;
}

/** Извлекает валидные числовые лимиты `options.limits` для безопасного воспроизведения на replay (#1918). */
function extractMultipartLimits(options: unknown): MultipartLimitsSnapshot | undefined {
  if (!options || typeof options !== 'object') return undefined;
  const rawLimits = (options as { limits?: unknown }).limits;
  if (!rawLimits || typeof rawLimits !== 'object') return undefined;
  const src = rawLimits as Record<string, unknown>;
  const snapshot: MultipartLimitsSnapshot = {};
  for (const key of ['fileSize', 'files', 'fields', 'parts'] as const) {
    const val = src[key];
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
      snapshot[key] = val;
    }
  }
  return Object.keys(snapshot).length > 0 ? snapshot : undefined;
}

/** Проверяет, является ли ответ бинарным потоком/буфером, не подлежащим JSON-кэшированию. */
export function isBinaryIdempotentResponse(body: unknown): boolean {
  return body instanceof StreamableFile || Buffer.isBuffer(body) || body instanceof Uint8Array;
}

/** Извлекает отсортированные пары query-параметров из URL (независимо от порядка ключей, #1918). */
export function extractSortedQueryPairs(url: string | undefined): [string, string][] {
  if (!url) return [];
  const qIdx = url.indexOf('?');
  if (qIdx < 0) return [];
  const hashIdx = url.indexOf('#', qIdx + 1);
  const rawQuery = hashIdx >= 0 ? url.slice(qIdx + 1, hashIdx) : url.slice(qIdx + 1);
  if (!rawQuery) return [];
  const params = new URLSearchParams(rawQuery);
  return [...params.entries()].sort((a, b) =>
    a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0]),
  );
}

/** Проверяет, является ли входящий запрос `multipart/form-data`. */
export function isMultipartRequest(request: FastifyRequest): boolean {
  const req = request as MultipartRequestLike;
  if (typeof req.isMultipart === 'function') return req.isMultipart();
  const contentType = request.headers['content-type'];
  return (
    typeof contentType === 'string' && contentType.toLowerCase().startsWith('multipart/form-data')
  );
}

/** Инициализирует SHA-256 хэшер для multipart-нагрузки с учётом отсортированных query-параметров. */
function createMultipartHasher(queryPairs: readonly [string, string][]): Hash {
  const hasher = createHash('sha256');
  if (queryPairs.length > 0) {
    hasher.update(`query:${stableStringify(queryPairs)}\0`);
  }
  hasher.update('multipart:\0');
  return hasher;
}

/** Записывает метаданные текстового поля или заголовок файловой части в потоковый хэшер. */
function updatePartHeader(hasher: Hash, part: MultipartPartLike): void {
  if (part.type === 'file') {
    hasher.update(`file:${part.fieldname}\0${part.filename ?? ''}\0${part.mimetype ?? ''}\0`);
    return;
  }
  hasher.update(`field:${part.fieldname}\0${String(part.value ?? '')}\0`);
}

/**
 * Оборачивает `request.parts()` для потокового вычисления SHA-256 полезной нагрузки
 * (поля + имена/MIME/байты файлов) без буферизации в память и без зависимости от
 * случайного boundary `multipart/form-data` (#1918).
 */
export function attachMultipartHashTracker(
  request: FastifyRequest,
  queryPairs: readonly [string, string][],
): MultipartHashTracker | null {
  const req = request as MultipartRequestLike;
  if (typeof req.parts !== 'function') return null;

  const originalParts = req.parts.bind(req);
  const hasher = createMultipartHasher(queryPairs);
  let touched = false;
  let partsCount = 0;
  let completed = false;
  let capturedLimits: MultipartLimitsSnapshot | undefined;
  let finalizedDigest: string | null = null;

  req.parts = ((options?: unknown) => {
    touched = true;
    capturedLimits = extractMultipartLimits(options) ?? capturedLimits;
    const source = originalParts(options);
    async function* wrapped(): AsyncIterableIterator<MultipartPartLike> {
      try {
        for await (const part of source) {
          partsCount += 1;
          updatePartHeader(hasher, part);
          if (part.type === 'file' && part.file) {
            const origFile = part.file;
            const tee = new Transform({
              transform(chunk: Buffer, _encoding, callback) {
                hasher.update(chunk);
                callback(null, chunk);
              },
              flush(callback) {
                hasher.update('\0:endfile\0');
                callback();
              },
              destroy(err, callback) {
                // При досрочном закрытии потребителя (throw в for await / ошибке pipeline)
                // отсоединяем и закрываем исходный busboy-поток, чтобы сокет не зависал на backpressure (#1918).
                origFile.unpipe?.(this);
                if (!origFile.readableEnded && !origFile.destroyed) {
                  if (typeof origFile.destroy === 'function') {
                    origFile.destroy(err ?? undefined);
                  } else {
                    origFile.resume();
                  }
                }
                callback(err);
              },
            });
            // Защитный слушатель error (как в @fastify/multipart на origFile): предотвращает
            // uncaughtException при обрыве сокета до подписки потребителя или в ветке file.resume() (#1918).
            tee.on('error', () => undefined);
            Object.defineProperty(tee, 'truncated', {
              get: () => origFile.truncated ?? false,
            });
            Object.defineProperty(tee, 'bytesRead', {
              get: () => origFile.bytesRead ?? 0,
            });
            origFile.on('error', (err) => {
              if (!tee.destroyed) {
                tee.destroy(err instanceof Error ? err : new Error(String(err)));
              }
            });
            origFile.pipe(tee);
            part.file = tee as unknown as MultipartPartLike['file'];
          }
          yield part;
        }
        completed = true;
      } finally {
        if (typeof source.return === 'function') {
          await source.return();
        }
      }
    }
    return wrapped();
  }) as MultipartRequestLike['parts'];

  return {
    finalize() {
      if (!touched) return null;
      if (finalizedDigest === null) {
        finalizedDigest = hasher.digest('hex');
      }
      return {
        bodyHash: finalizedDigest,
        partsCount,
        completed,
        ...(capturedLimits ? { limits: capturedLimits } : {}),
      };
    },
  };
}

/**
 * Вычисляет SHA-256 multipart-запроса при повторном `Idempotency-Key` (replay),
 * когда контроллер не запускается (#1918). Потоково читает `request.parts()` с теми же
 * `limits`, что передавал оригинальный хендлер, дренируя остаток потока.
 */
export async function hashMultipartForReplay(
  request: FastifyRequest,
  queryPairs: readonly [string, string][],
  options: {
    maxHashedParts?: number;
    expectCompleted?: boolean;
    limits?: MultipartLimitsSnapshot;
  },
): Promise<string | null> {
  const req = request as MultipartRequestLike;
  if (typeof req.parts !== 'function') return null;

  const hasher = createMultipartHasher(queryPairs);
  let index = 0;
  const maxHashed =
    options.expectCompleted === false && typeof options.maxHashedParts === 'number'
      ? options.maxHashedParts
      : Number.POSITIVE_INFINITY;

  const partsIter = options.limits ? req.parts({ limits: options.limits }) : req.parts();
  for await (const part of partsIter) {
    index += 1;
    const shouldHash = index <= maxHashed;
    if (shouldHash) {
      updatePartHeader(hasher, part);
    }
    if (part.type === 'file' && part.file) {
      if (shouldHash) {
        for await (const chunk of part.file) {
          hasher.update(chunk as Buffer);
        }
        hasher.update('\0:endfile\0');
      } else {
        part.file.resume();
      }
    }
  }
  return hasher.digest('hex');
}

/** Вычисляет базовый хэш тела + отсортированных query-параметров (обратно совместим без query, #1918). */
export function computeNonMultipartHash(
  body: unknown,
  queryPairs: readonly [string, string][],
  multipart: boolean,
): string {
  if (multipart) {
    return sha256Hex(
      stableStringify({
        multipart: 'unconsumed',
        ...(queryPairs.length > 0 ? { query: queryPairs } : {}),
      }),
    );
  }
  if (queryPairs.length > 0) {
    return sha256Hex(stableStringify({ query: queryPairs, body }));
  }
  return sha256Hex(stableStringify(body));
}

/** Вычисляет хэш входящего запроса для сверки при replay (для multipart читает поток `request.parts()`, #1918). */
export async function resolveIdempotencyReplayHash(
  request: FastifyRequest,
  cached: {
    multipartParts?: number;
    multipartCompleted?: boolean;
    multipartLimits?: MultipartLimitsSnapshot;
  },
  fallbackHash: string,
  queryPairs: readonly [string, string][],
  multipart: boolean,
): Promise<string> {
  if (!multipart || cached.multipartParts === undefined) {
    return fallbackHash;
  }
  try {
    const digest = await hashMultipartForReplay(request, queryPairs, {
      maxHashedParts: cached.multipartParts,
      expectCompleted: cached.multipartCompleted,
      limits: cached.multipartLimits,
    });
    return digest ?? fallbackHash;
  } catch {
    throw new DomainException(
      ErrorCode.CONFLICT,
      'Idempotency key was used with a different payload',
    );
  }
}

/** Сериализует кэшируемую запись ответа идемпотентности (или sentinel при превышении `maxBytes`, #1431, #1918). */
export function serializeIdempotentRecord(input: {
  body: unknown;
  bodyHash: string;
  statusCode?: number;
  multipart?: { partsCount: number; completed: boolean; limits?: MultipartLimitsSnapshot } | null;
  maxBytes: number;
}): string {
  const meta = {
    bodyHash: input.bodyHash,
    ...(input.statusCode !== undefined ? { statusCode: input.statusCode } : {}),
    ...(input.multipart
      ? {
          multipartParts: input.multipart.partsCount,
          multipartCompleted: input.multipart.completed,
          ...(input.multipart.limits ? { multipartLimits: input.multipart.limits } : {}),
        }
      : {}),
  };
  const raw = JSON.stringify({ body: input.body, ...meta });
  return Buffer.byteLength(raw, 'utf8') > input.maxBytes
    ? JSON.stringify({ ...meta, uncached: true })
    : raw;
}
