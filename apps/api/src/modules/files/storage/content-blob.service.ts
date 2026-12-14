import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { ErrorCode } from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { FILES_CONFIG, type FilesConfig } from '../files.config.js';
import { cleanupStuckDeletingBatchOp, finalizeDeletingBlobsOp } from './blob-cleanup.util.js';
import { EMPTY_CONTENT_SHA256, buildBlobStorageKey, buildStagingKey } from './blob-key.util.js';
import {
  CAS_STORAGE_CONTENT_TYPE,
  INLINE_CAS_BUDGET_BYTES,
  INLINE_CAS_THRESHOLD_BYTES,
  readExactBufferWithSha256,
  type StagedBlobCandidate,
} from './blob-stream.util.js';
import {
  BlobVanishedRetryError,
  FileBlobsRepository,
  type DeletingBlobRef,
  type EnsureActiveBlobResult,
  type FileBlobRow,
} from './file-blobs.repository.js';
import { MinioStorageDriver } from './minio-storage.driver.js';

export {
  CAS_STORAGE_CONTENT_TYPE,
  INLINE_CAS_BUDGET_BYTES,
  INLINE_CAS_THRESHOLD_BYTES,
  type StagedBlobCandidate,
};

/** Максимум повторов при редкой гонке мгновенного удаления `active`-блоба. */
const MAX_CAS_RETRIES = 3;

/**
 * Ядро контентно-адресуемого хранилища (CAS, ADR-0068, #1504):
 * - Двухуровневая загрузка (`storeStream`): inline ≤ 4 МиБ (в рамках 64 МиБ RAM-бюджета,
 *   дубликат = 0 S3 IO) и потоковый `files/staging/<uuid>` + серверный `CopyObject` для > 4 МиБ.
 * - Буферный цикл `stageBufferForCommit` + `commitStagedInTx` + `cleanupUnusedCandidate`
 *   для ONLYOFFICE и Gotenberg (сохраняет порядок блокировок `file_objects → file_blobs`).
 * - Пост-коммитная fail-soft уборка `finalizeDeletingBlobs` и страховочная дочистка.
 */
@Injectable()
export class ContentBlobService {
  /** Текущий объём RAM, зарезервированный активными inline-загрузками процесса. */
  private inFlightInlineBytes = 0;

  constructor(
    private readonly driver: MinioStorageDriver,
    private readonly blobsRepo: FileBlobsRepository,
    private readonly txRunner: TransactionRunner,
    @Inject(FILES_CONFIG) private readonly config: FilesConfig,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(ContentBlobService.name);
  }

  /** Текущий зарезервированный объём inline-буферов (для диагностики и unit-тестов). */
  getInFlightInlineBytes(): number {
    return this.inFlightInlineBytes;
  }

  /**
   * Сохраняет поток в CAS и атомарно выполняет `persistLinkInTx(tx, blob)` в той же
   * транзакции БД, что и привязка `file_blobs`. При сбое/откате или проигрыше гонки
   * автоматически удаляет незадействованный физический ключ из SILO (фикс F1).
   */
  async storeStream<T>(
    size: number,
    content: Readable,
    persistLinkInTx: (tx: TransactionClient, blob: FileBlobRow) => Promise<T>,
  ): Promise<T> {
    const useInline =
      size <= INLINE_CAS_THRESHOLD_BYTES &&
      this.inFlightInlineBytes + size <= INLINE_CAS_BUDGET_BYTES;
    if (useInline) {
      this.inFlightInlineBytes += size;
      try {
        return await this.storeStreamInline(size, content, persistLinkInTx);
      } finally {
        this.inFlightInlineBytes -= size;
      }
    }
    return this.storeStreamViaStaging(size, content, persistLinkInTx);
  }

  /**
   * Готовит буфер (ONLYOFFICE / PDF Gotenberg) к коммиту под замком `file_objects FOR UPDATE`:
   * при наличии `active`-блоба (и `!forceUpload`) не выполняет S3-запись; иначе кладёт
   * кандидат в поколенческий ключ `files/blobs/...` вне транзакции.
   */
  async stageBufferForCommit(
    body: Buffer,
    sha256: string,
    opts?: { forceUpload?: boolean },
  ): Promise<StagedBlobCandidate> {
    if (body.length === 0 && sha256 !== EMPTY_CONTENT_SHA256) {
      throw new Error('Zero-length SHA-256 invariant violated');
    }
    if (!opts?.forceUpload) {
      const existing = await this.blobsRepo.findActiveBySha256(this.config.bucket, sha256);
      if (existing) {
        return { sha256, size: body.length, candidate: null, uploadedCandidateKey: null };
      }
    }
    const candidateId = randomUUID();
    const candidateKey = buildBlobStorageKey(sha256, candidateId);
    // Передаём Buffer напрямую без обёртки Readable.from — избегаем повторного копирования в RAM.
    await this.driver.put(candidateKey, body.length, CAS_STORAGE_CONTENT_TYPE, body);
    return {
      sha256,
      size: body.length,
      candidate: { id: candidateId, storageKey: candidateKey },
      uploadedCandidateKey: candidateKey,
    };
  }

  /** Привязывает подготовленный `staged`-кандидат внутри транзакции (после `file_objects FOR UPDATE`). */
  commitStagedInTx(
    tx: TransactionClient,
    staged: StagedBlobCandidate,
  ): Promise<EnsureActiveBlobResult> {
    return this.blobsRepo.ensureActiveInTx(tx, {
      bucket: this.config.bucket,
      sha256: staged.sha256,
      size: staged.size,
      candidate: staged.candidate,
    });
  }

  /** Удаляет физический ключ в SILO ТОЛЬКО если вызов сам залил его и не привязал в БД (C3). */
  async cleanupUnusedCandidate(staged: StagedBlobCandidate, usedCandidate: boolean): Promise<void> {
    if (staged.uploadedCandidateKey && !usedCandidate) {
      await this.removeKeyBestEffort(staged.uploadedCandidateKey, 'unused candidate');
    }
  }

  /**
   * Пост-коммитное fail-soft удаление физических объектов SILO и финализация строк
   * `file_blobs (state = 'deleting')`. Сбой SILO не откатывает транзакцию БД.
   */
  finalizeDeletingBlobs(
    deletingBlobs: readonly DeletingBlobRef[],
    legacyKeys: readonly string[] = [],
  ): Promise<{ deletedBlobs: number; failed: boolean }> {
    return finalizeDeletingBlobsOp(
      { driver: this.driver, blobsRepo: this.blobsRepo, logger: this.logger },
      deletingBlobs,
      legacyKeys,
    );
  }

  /** Страховочная дочистка одной пачки зависших `deleting`-блобов старше `olderThanMinutes`. */
  cleanupStuckDeletingBatch(
    olderThanMinutes = 5,
    limit = 100,
    skipIds: readonly string[] = [],
  ): Promise<{ scanned: number; deleted: number; failedIds: string[] }> {
    return cleanupStuckDeletingBatchOp(
      { driver: this.driver, blobsRepo: this.blobsRepo, logger: this.logger },
      olderThanMinutes,
      limit,
      skipIds,
    );
  }

  /** Ветка inline-загрузки (≤ 4 МиБ, дубликат = 0 обращений к SILO). */
  private async storeStreamInline<T>(
    size: number,
    content: Readable,
    persistLinkInTx: (tx: TransactionClient, blob: FileBlobRow) => Promise<T>,
  ): Promise<T> {
    const { buffer, sha256 } = await readExactBufferWithSha256(content, size);
    const fastResult = await this.tryAttachExistingInTx(sha256, persistLinkInTx);
    if (fastResult.attached) return fastResult.value;

    for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt++) {
      const staged = await this.stageBufferForCommit(buffer, sha256, { forceUpload: true });
      const committed = await this.commitWithCompensation(staged, persistLinkInTx);
      if (committed.ok) return committed.value;
    }
    throw new BlobVanishedRetryError(sha256);
  }

  /** Потоковая ветка (> 4 МиБ или исчерпан inline-бюджет): staging → fast-path / CopyObject. */
  private async storeStreamViaStaging<T>(
    size: number,
    content: Readable,
    persistLinkInTx: (tx: TransactionClient, blob: FileBlobRow) => Promise<T>,
  ): Promise<T> {
    const stagingKey = buildStagingKey(randomUUID());
    const { bytes, sha256 } = await this.driver.putWithHash(
      stagingKey,
      size,
      CAS_STORAGE_CONTENT_TYPE,
      content,
    );
    if (bytes !== size) {
      await this.removeKeyBestEffort(stagingKey, 'staging size mismatch');
      throw new DomainException(
        ErrorCode.FILE_SIZE_MISMATCH,
        'Streamed bytes do not match declared size',
        { declared: size, streamed: bytes },
      );
    }

    try {
      const fastResult = await this.tryAttachExistingInTx(sha256, persistLinkInTx);
      if (fastResult.attached) return fastResult.value;

      for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt++) {
        const candidateId = randomUUID();
        const candidateKey = buildBlobStorageKey(sha256, candidateId);
        await this.driver.copy(stagingKey, candidateKey);
        const staged: StagedBlobCandidate = {
          sha256,
          size,
          candidate: { id: candidateId, storageKey: candidateKey },
          uploadedCandidateKey: candidateKey,
        };
        const committed = await this.commitWithCompensation(staged, persistLinkInTx);
        if (committed.ok) return committed.value;
      }
      throw new BlobVanishedRetryError(sha256);
    } finally {
      await this.removeKeyBestEffort(stagingKey, 'staging cleanup');
    }
  }

  /** Пытается привязаться к существующему `active`-блобу в одной tx без записи в SILO. */
  private tryAttachExistingInTx<T>(
    sha256: string,
    persistLinkInTx: (tx: TransactionClient, blob: FileBlobRow) => Promise<T>,
  ): Promise<{ attached: true; value: T } | { attached: false }> {
    return this.txRunner.run(async (tx) => {
      const existing = await this.blobsRepo.lockActiveBySha256InTx(tx, this.config.bucket, sha256);
      if (!existing) return { attached: false as const };
      const value = await persistLinkInTx(tx, existing);
      return { attached: true as const, value };
    });
  }

  /** Коммитит `staged` + `persistLinkInTx` в одной tx с гарантированной S3-компенсацией. */
  private async commitWithCompensation<T>(
    staged: StagedBlobCandidate,
    persistLinkInTx: (tx: TransactionClient, blob: FileBlobRow) => Promise<T>,
  ): Promise<{ ok: true; value: T } | { ok: false }> {
    let usedCandidate = false;
    try {
      const value = await this.txRunner.run(async (tx) => {
        const ensured = await this.commitStagedInTx(tx, staged);
        usedCandidate = ensured.usedCandidate;
        return persistLinkInTx(tx, ensured.blob);
      });
      await this.cleanupUnusedCandidate(staged, usedCandidate);
      return { ok: true, value };
    } catch (error) {
      await this.cleanupUnusedCandidate(staged, false);
      if (error instanceof BlobVanishedRetryError) return { ok: false };
      throw error;
    }
  }

  /** Best-effort удаление временного или проигравшего гонку ключа SILO. */
  private async removeKeyBestEffort(key: string, context: string): Promise<void> {
    try {
      await this.driver.remove([key]);
    } catch (err) {
      this.logger.warn({ err, key, context }, 'Не удалось удалить временный ключ SILO');
    }
  }
}
