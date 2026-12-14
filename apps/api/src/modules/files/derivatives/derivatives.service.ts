import { Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import { PinoLogger } from 'nestjs-pino';
import { fileExtension } from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { FileAccessRegistry } from '../../../core/ports/file-access.registry.js';
import { readErrorBodySnippet } from '../../../core/redis/bullmq-helpers.js';
import { FilesRepository } from '../files.repository.js';
import { ContentBlobService } from '../storage/content-blob.service.js';
import { BlobVanishedRetryError, FileBlobsRepository } from '../storage/file-blobs.repository.js';
import { MinioStorageDriver } from '../storage/minio-storage.driver.js';
import { DERIVATIVES_CONFIG, type DerivativesConfig } from './derivatives.config.js';
import { DerivativesRepository } from './derivatives.repository.js';

/** Потолок буферизации конвертации: над лимитом загрузки вложений (100 МБ). */
const CONVERT_CAP_BYTES = 110 * 1024 * 1024;
/** Количество кандидатов-доноров PDF, проверяемых при дедупликации (Р5). */
const MAX_DONOR_CANDIDATES = 5;

/**
 * Генерация PDF-производной (#139, #1504):
 * 1) Для неконфиденциального CAS-файла сначала ищет готовый PDF-блоб донора по
 *    `sourceSha256` под замком `file_objects FOR UPDATE → file_blobs FOR UPDATE`
 *    с проверкой `isTextDenied(..., tx)` (ADR-0050).
 * 2) Иначе конвертирует через Gotenberg и сохраняет PDF в CAS через
 *    `stageBufferForCommit` с порядком блокировок `file_objects → file_blobs`.
 */
@Injectable()
export class DerivativesService {
  constructor(
    private readonly files: FilesRepository,
    private readonly derivatives: DerivativesRepository,
    private readonly driver: MinioStorageDriver,
    private readonly contentBlobs: ContentBlobService,
    private readonly blobsRepo: FileBlobsRepository,
    private readonly txRunner: TransactionRunner,
    private readonly fileAccess: FileAccessRegistry,
    @Inject(DERIVATIVES_CONFIG) private readonly config: DerivativesConfig,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(DerivativesService.name);
  }

  /** Есть ли смысл генерировать PDF для этого имени файла (спека #139). */
  shouldGeneratePdf(name: string): boolean {
    return this.config.pdfExtensions.includes(fileExtension(name));
  }

  async generatePdf(fileId: string, version: number): Promise<void> {
    if (!this.config.gotenbergUrl) {
      this.logger.info('Gotenberg не настроен (GOTENBERG_URL) — производные пропущены');
      return;
    }
    const file = await this.files.findById(fileId);
    if (!file || file.scanStatus === 'infected' || file.version !== version) return;
    if (!this.shouldGeneratePdf(file.name)) return;

    const previous = await this.derivatives.find(fileId, version, 'pdf');
    if (previous?.status === 'ready') return;
    await this.derivatives.ensurePending({ fileObjectId: fileId, version, kind: 'pdf' });

    // Для legacy-файлов (`blobId === null`) `sourceFileSha256` остаётся null (без донорства).
    const sourceFileSha256 = file.blobId ? await this.files.findBlobSha256(file.blobId) : null;

    if (sourceFileSha256 && !(await this.fileAccess.isTextDenied(fileId))) {
      const donorOutcome = await this.tryReuseDonorPdf(
        fileId,
        version,
        file.ownerId,
        sourceFileSha256,
      );
      if (donorOutcome === 'reused' || donorOutcome === 'aborted') return;
    }

    const source = await this.driver.get(file.key);
    const pdfBytes = await this.convertToPdf(source, file.name);
    const pdfSha256 = createHash('sha256').update(pdfBytes).digest('hex');

    await this.persistGeneratedPdf(fileId, version, pdfBytes, pdfSha256, sourceFileSha256);
  }

  /**
   * Пытается переиспользовать готовый PDF-блоб донора того же владельца без вызова Gotenberg.
   * Строго соблюдает порядок блокировок `file_objects FOR UPDATE → file_blobs FOR UPDATE`,
   * проверяет актуальный статус производной и `isTextDenied` внутри транзакции (ADR-0050).
   */
  private async tryReuseDonorPdf(
    fileId: string,
    version: number,
    ownerId: string,
    sourceFileSha256: string,
  ): Promise<'reused' | 'aborted' | 'fallback'> {
    const candidates = await this.derivatives.findReadyCandidatesBySourceSha256(
      sourceFileSha256,
      'pdf',
      fileId,
      ownerId,
      MAX_DONOR_CANDIDATES,
    );
    for (const candidate of candidates) {
      const outcome = await this.txRunner.run(async (tx) => {
        const valid = await this.lockEligibleFileInTx(tx, fileId, version);
        if (!valid) return 'aborted' as const;
        // Повторно проверяем статус производной под замком — исключаем перезапись готового blobId.
        const current = await this.derivatives.find(fileId, version, 'pdf', tx);
        if (!current || current.status === 'ready') return 'aborted' as const;
        if (await this.fileAccess.isTextDenied(fileId, tx)) return 'target_denied' as const;
        if (await this.fileAccess.isTextDenied(candidate.fileObjectId, tx)) {
          return 'try_next' as const;
        }
        const donorBlob = await this.blobsRepo.lockActiveByIdInTx(tx, candidate.blobId);
        if (!donorBlob) return 'try_next' as const;

        await this.derivatives.markReady(
          {
            fileObjectId: fileId,
            version,
            kind: 'pdf',
            key: donorBlob.storageKey,
            blobId: donorBlob.id,
            sourceSha256: sourceFileSha256,
            size: donorBlob.size,
          },
          tx,
        );
        return 'reused' as const;
      });

      if (outcome === 'reused') {
        this.logger.info(
          { fileId, version, donorFileId: candidate.fileObjectId },
          'PDF-производная переиспользована по SHA-256 без Gotenberg',
        );
        return 'reused';
      }
      if (outcome === 'aborted') return 'aborted';
      if (outcome === 'target_denied') return 'fallback';
    }
    return 'fallback';
  }

  /**
   * Сохраняет PDF от Gotenberg в CAS по паттерну Р4 (`stageBufferForCommit` + цикл до 3
   * повторов на `BlobVanishedRetryError`) с порядком `file_objects FOR UPDATE → file_blobs`.
   */
  private async persistGeneratedPdf(
    fileId: string,
    version: number,
    pdfBytes: Buffer,
    pdfSha256: string,
    sourceFileSha256: string | null,
  ): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const staged = await this.contentBlobs.stageBufferForCommit(pdfBytes, pdfSha256, {
        forceUpload: attempt > 0,
      });
      try {
        const res = await this.txRunner.run(async (tx) => {
          const valid = await this.lockEligibleFileInTx(tx, fileId, version);
          if (!valid) return { outcome: 'aborted' as const, usedCandidate: false, bytes: 0 };

          // Исключаем вечную утечку старого PDF-блоба при конкурентном прогоне Gotenberg (stalled job).
          const current = await this.derivatives.find(fileId, version, 'pdf', tx);
          if (!current || current.status === 'ready') {
            return { outcome: 'aborted' as const, usedCandidate: false, bytes: 0 };
          }

          // Повторная проверка грифа после Gotenberg (закрывает TOCTOU смены конфиденциальности).
          const deniedNow = await this.fileAccess.isTextDenied(fileId, tx);
          const ensured = await this.contentBlobs.commitStagedInTx(tx, staged);
          await this.derivatives.markReady(
            {
              fileObjectId: fileId,
              version,
              kind: 'pdf',
              key: ensured.blob.storageKey,
              blobId: ensured.blob.id,
              sourceSha256: deniedNow ? null : sourceFileSha256,
              size: ensured.blob.size,
            },
            tx,
          );
          return {
            outcome: 'saved' as const,
            usedCandidate: ensured.usedCandidate,
            bytes: ensured.blob.size,
          };
        });
        await this.contentBlobs.cleanupUnusedCandidate(staged, res.usedCandidate);
        if (res.outcome === 'saved') {
          this.logger.info({ fileId, version, bytes: res.bytes }, 'PDF-производная готова');
        }
        return;
      } catch (error) {
        await this.contentBlobs.cleanupUnusedCandidate(staged, false);
        if (error instanceof BlobVanishedRetryError && attempt < 2) continue;
        throw error;
      }
    }
  }

  /** Блокирует `file_objects` 1-м в транзакции и проверяет актуальность версии и карантина. */
  private async lockEligibleFileInTx(
    tx: TransactionClient,
    fileId: string,
    expectedVersion: number,
  ): Promise<boolean> {
    const locked = await this.files.lockForSave(tx, fileId);
    if (!locked) return false;
    const { file } = locked;
    return file.version === expectedVersion && file.scanStatus !== 'infected';
  }

  /** Конвертация через Gotenberg (LibreOffice): office-байты → PDF-байты. */
  async convertToPdf(source: Readable, fileName: string): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let total = 0;
    try {
      for await (const chunk of source) {
        total += (chunk as Buffer).length;
        if (total > CONVERT_CAP_BYTES) {
          source.destroy();
          throw new Error(`source exceeds cap for ${fileName}`);
        }
        chunks.push(Buffer.from(chunk));
      }
    } finally {
      if (!source.destroyed) source.destroy();
    }
    const form = new FormData();
    // Передаём обезличенное имя (только расширение), чтобы LibreOffice не запекал чужое имя в полях FILENAME.
    const ext = fileExtension(fileName);
    const anonymizedName = ext ? `document.${ext}` : 'document';
    form.append('files', new Blob([Buffer.concat(chunks, total)]), anonymizedName);
    const response = await fetch(`${this.config.gotenbergUrl}/forms/libreoffice/convert`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) {
      const detail = await readErrorBodySnippet(response);
      throw new Error(
        `Gotenberg convert failed (${response.status}) for ${fileName}${detail ? `: ${detail}` : ''}`,
      );
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length === 0) throw new Error(`Gotenberg returned empty PDF for ${fileName}`);
    return bytes;
  }

  /** Финал неудачной генерации (исчерпаны ретраи очереди): статус failed с причиной. */
  async markFailed(fileId: string, version: number, error: unknown): Promise<void> {
    await this.derivatives
      .markFailed({ fileObjectId: fileId, version, kind: 'pdf' }, String(error))
      .catch(() => undefined);
  }
}
