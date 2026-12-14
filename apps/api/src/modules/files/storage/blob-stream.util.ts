import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import { ErrorCode } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { EMPTY_CONTENT_SHA256 } from './blob-key.util.js';

/** Порог inline-загрузки с мгновенным расчётом SHA-256 в RAM (4 МиБ, ADR-0068). */
export const INLINE_CAS_THRESHOLD_BYTES = 4 * 1024 * 1024;

/** Глобальный потолок RAM под одновременные inline-буферы процесса API (64 МиБ). */
export const INLINE_CAS_BUDGET_BYTES = 64 * 1024 * 1024;

/** Нейтральный Content-Type физических блобов в SILO (клиентский MIME хранится в БД). */
export const CAS_STORAGE_CONTENT_TYPE = 'application/octet-stream';

/** Подготовленный кандидат блоба для сервисов с собственным локом `file_objects FOR UPDATE`. */
export interface StagedBlobCandidate {
  sha256: string;
  size: number;
  candidate: { id: string; storageKey: string } | null;
  /** Ключ объекта, который реально залил этот вызов (null на fast-path при дубле). */
  uploadedCandidateKey: string | null;
}

/**
 * Читает поток точно до `expectedSize` байт, вычисляя SHA-256 на лету.
 * При превышении `expectedSize` немедленно дренирует остаток (`content.resume()`),
 * чтобы `@fastify/multipart` не завис на невычитанной части, и бросает `FILE_SIZE_MISMATCH`.
 */
export async function readExactBufferWithSha256(
  content: Readable,
  expectedSize: number,
): Promise<{ buffer: Buffer; sha256: string }> {
  const chunks: Buffer[] = [];
  let total = 0;
  const hash = createHash('sha256');
  try {
    for await (const raw of content) {
      const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as Uint8Array);
      total += chunk.length;
      if (total > expectedSize) {
        content.resume();
        throw new DomainException(
          ErrorCode.FILE_SIZE_MISMATCH,
          'Streamed bytes do not match declared size',
          { declared: expectedSize, streamed: total },
        );
      }
      hash.update(chunk);
      chunks.push(chunk);
    }
  } catch (error) {
    if (error instanceof DomainException) throw error;
    throw new DomainException(
      ErrorCode.FILE_SIZE_MISMATCH,
      'Streamed bytes do not match declared size',
      { declared: expectedSize, streamed: total },
    );
  }
  if (total !== expectedSize) {
    throw new DomainException(
      ErrorCode.FILE_SIZE_MISMATCH,
      'Streamed bytes do not match declared size',
      { declared: expectedSize, streamed: total },
    );
  }
  const sha256 = hash.digest('hex');
  if (total === 0 && sha256 !== EMPTY_CONTENT_SHA256) {
    throw new Error('Zero-length SHA-256 invariant violated');
  }
  return { buffer: total === 0 ? Buffer.alloc(0) : Buffer.concat(chunks, total), sha256 };
}
