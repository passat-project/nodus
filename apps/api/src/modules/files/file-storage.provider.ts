import { Inject, Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { ErrorCode, FILE_EVENTS, type StorageDeleteReason } from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { EventBus } from '../../core/events/event-bus.js';
import type {
  FileStorage,
  FileStorageContent,
  FileStorageSaveInput,
} from '../../core/ports/file-storage.port.js';
import { FILES_CONFIG, STORAGE_MAX_FILE_BYTES, type FilesConfig } from './files.config.js';
import { DerivativesRepository } from './derivatives/derivatives.repository.js';
import { FilesRepository } from './files.repository.js';
import { safeContentType } from './safe-content-type.js';
import { safeFileName } from '../../core/http/safe-file-name.js';
import { ContentBlobService } from './storage/content-blob.service.js';
import { FileBlobsRepository, type DeletingBlobRef } from './storage/file-blobs.repository.js';
import { FilesTrashRepository } from './storage/files-trash.repository.js';
import { MinioStorageDriver } from './storage/minio-storage.driver.js';
import { cloneFileObjects } from './file-storage-clone.helper.js';

/** Заменяет расширение имени файла на `.pdf` для отдачи PDF-производной. */
function pdfDerivativeFileName(originalName: string): string {
  const safe = safeFileName(originalName);
  const dot = safe.lastIndexOf('.');
  const base = dot > 0 ? safe.slice(0, dot) : safe;
  return `${base}.pdf`;
}

/**
 * Реализация порта FILE_STORAGE (ADR-0013 + ADR-0068, #1504): сохранение через
 * контентно-адресуемый слой `ContentBlobService` (единый физический блоб на SHA-256),
 * безопасное удаление БД → SILO с переводом 0-ссылочных блобов в `deleting` и
 * пост-коммитным сбросом `metaCache` (фикс F3/F4).
 */
@Injectable()
export class FileStorageProvider implements FileStorage {
  constructor(
    private readonly driver: MinioStorageDriver,
    private readonly repository: FilesRepository,
    private readonly derivatives: DerivativesRepository,
    @Inject(FILES_CONFIG) private readonly config: FilesConfig,
    private readonly contentBlobs: ContentBlobService,
    private readonly trashRepo: FilesTrashRepository,
    private readonly txRunner: TransactionRunner,
    @Optional() private readonly eventBus?: EventBus,
    @Optional() private readonly blobsRepo?: FileBlobsRepository,
    @Optional() private readonly logger?: PinoLogger,
  ) {
    this.logger?.setContext(FileStorageProvider.name);
  }

  async save(input: FileStorageSaveInput, content: Readable): Promise<{ fileId: string }> {
    if (!Number.isSafeInteger(input.size) || input.size < 0) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Invalid file size declared');
    }
    if (input.size > STORAGE_MAX_FILE_BYTES) {
      throw new DomainException(
        ErrorCode.FILE_SIZE_MISMATCH,
        'File exceeds storage limit',
        { maxBytes: STORAGE_MAX_FILE_BYTES },
        413,
      );
    }

    const fileId = randomUUID();
    // Имя и mime — клиентские (multipart): санитизируем при сохранении (#1005).
    const name = safeFileName(input.name);
    const mime = safeContentType(input.mime);

    await this.contentBlobs.storeStream(input.size, content, (tx, blob) =>
      this.repository.createWithVersion(
        {
          id: fileId,
          ownerId: input.ownerId,
          bucket: this.config.bucket,
          key: blob.storageKey,
          blobId: blob.id,
          name,
          mime,
          size: input.size,
          derivedFrom: input.derivedFrom ?? null,
        },
        tx,
      ),
    );
    return { fileId };
  }

  async get(fileId: string): Promise<FileStorageContent | null> {
    const row = await this.repository.findById(fileId);
    // Карантинный гейт (ADR-0028, фикс F3): заражённые файлы никогда не отдаются.
    if (!row || row.scanStatus === 'infected') return null;
    try {
      const stream = await this.driver.get(row.key);
      // Legacy-строки (до санитизации на входе, #1005) отдаём потребителям
      // чистыми: имя/mime — единая точка, а не каждый потребитель.
      return {
        stream,
        mime: safeContentType(row.mime),
        name: safeFileName(row.name),
        size: row.size,
      };
    } catch {
      // объект исчез (уборка/сбой) — для потребителя это «файла нет»
      return null;
    }
  }

  /** Отдаёт готовую PDF-производную текущей версии файла (#464). */
  async getDerivative(fileId: string, kind: 'pdf'): Promise<FileStorageContent | null> {
    const row = await this.repository.findById(fileId);
    if (!row || row.scanStatus === 'infected') return null;
    const derivative = await this.derivatives.find(fileId, row.version, kind);
    if (!derivative || derivative.status !== 'ready' || !derivative.key) return null;
    try {
      const stream = await this.driver.get(derivative.key);
      return {
        stream,
        mime: derivative.mime || 'application/pdf',
        name: pdfDerivativeFileName(row.name),
        size: derivative.size,
      };
    } catch {
      return null;
    }
  }

  /**
   * Безопасное удаление файлов по порту FILE_STORAGE (Р6, фикс F4):
   * порядок БД → SILO (`onlyRoots: false` для поддержки удаления дочерних миниатюр),
   * публикация `FILE_EVENTS.TEXT_PURGED` в транзакции и fail-soft уборка SILO после COMMIT.
   */
  async remove(fileIds: string[]): Promise<void> {
    if (fileIds.length === 0) return;
    const collected = await this.txRunner.run(async (tx) => {
      const res = await this.trashRepo.collectAndDeleteInTx(tx, fileIds, {
        onlyRoots: false,
        onlyTrashed: false,
      });
      if (res.allDeletedIds.length > 0 && this.eventBus) {
        await this.eventBus.emit(
          tx,
          FILE_EVENTS.TEXT_PURGED,
          { fileIds: res.allDeletedIds },
          { actorId: null, aggregateType: 'file', aggregateId: res.allDeletedIds[0] },
        );
      }
      return res;
    });
    if (collected.allDeletedIds.length > 0) {
      this.trashRepo.invalidateMetaCache(collected.allDeletedIds);
    }
    await this.contentBlobs.finalizeDeletingBlobs(collected.deletingBlobs, collected.legacyKeys);
  }

  /** Переносит файлы (вместе с дочерними дериватами) в 30-дневную корзину (#1238). */
  async trash(
    fileIds: string[],
    opts: {
      deletedBy: string | null;
      reason: StorageDeleteReason;
      beforeMutate?: (tx: TransactionClient, lockedIds: string[]) => Promise<string[] | void>;
    },
  ): Promise<{ affectedCount: number; freedBytes: number; affectedIds: string[] }> {
    const result = await this.txRunner.run(async (tx) => {
      const res = await this.trashRepo.trashFiles(tx, fileIds, {
        deletedBy: opts.deletedBy,
        reason: opts.reason,
        beforeMutate: opts.beforeMutate
          ? (lockedIds) => opts.beforeMutate!(tx, lockedIds)
          : undefined,
      });
      if (res.affectedIds.length > 0 && this.eventBus) {
        await this.eventBus.emit(
          tx,
          FILE_EVENTS.TRASHED,
          { fileIds: res.affectedIds, reason: opts.reason, actorId: opts.deletedBy },
          { actorId: opts.deletedBy, aggregateType: 'file', aggregateId: res.affectedIds[0] },
        );
        // ADR-0050: синхронно сносим векторные и текстовые чанки в модуле search.
        await this.eventBus.emit(
          tx,
          FILE_EVENTS.TEXT_PURGED,
          { fileIds: res.allIds },
          { actorId: opts.deletedBy, aggregateType: 'file', aggregateId: res.affectedIds[0] },
        );
      }
      return res;
    });
    if (result.allIds.length > 0) {
      this.trashRepo.invalidateMetaCache(result.allIds);
    }
    return {
      affectedCount: result.affectedIds.length,
      freedBytes: result.freedBytes,
      affectedIds: result.affectedIds,
    };
  }

  /** Восстанавливает файлы (и дочерние дериваты) из 30-дневной корзины (#1238).
   *  actorId обязателен: событие RESTORED требует не-nullable actorId (#1515). */
  async restore(
    fileIds: string[],
    actorId: string,
    opts?: { beforeMutate?: (tx: TransactionClient, lockedIds: string[]) => Promise<void> },
  ): Promise<{ affectedCount: number; restoredBytes: number; affectedIds: string[] }> {
    const result = await this.txRunner.run(async (tx) => {
      const res = await this.trashRepo.restoreFiles(tx, fileIds, {
        beforeMutate: opts?.beforeMutate
          ? (lockedIds) => opts.beforeMutate!(tx, lockedIds)
          : undefined,
      });
      if (res.affectedIds.length > 0 && this.eventBus) {
        await this.eventBus.emit(
          tx,
          FILE_EVENTS.RESTORED,
          { fileIds: res.affectedIds, actorId },
          { actorId, aggregateType: 'file', aggregateId: res.affectedIds[0] },
        );
      }
      return res;
    });
    if (result.allIds.length > 0) {
      this.trashRepo.invalidateMetaCache(result.allIds);
    }
    return {
      affectedCount: result.affectedIds.length,
      restoredBytes: result.restoredBytes,
      affectedIds: result.affectedIds,
    };
  }

  /** Физически удаляет файлы (БД → SILO) и публикует `file.purged` + `file.text_purged` (#1238, #1504). */
  async purgePermanently(
    fileIds: string[],
    actorId: string | null = null,
    opts?: {
      onlyTrashed?: boolean;
      beforeMutate?: (tx: TransactionClient, lockedIds: string[]) => Promise<string[]>;
      reportExcludeConfidential?: boolean;
      isConfidentialRootIds?: (tx: TransactionClient, rootIds: string[]) => Promise<Set<string>>;
    },
  ): Promise<{ affectedCount: number; freedBytes: number; affectedIds: string[] }> {
    const res = await this.txRunner.run(async (tx) => {
      const collected = await this.trashRepo.collectAndDeleteInTx(tx, fileIds, {
        onlyTrashed: opts?.onlyTrashed,
        onlyRoots: true,
        beforeMutate: opts?.beforeMutate
          ? (lockedIds) => opts.beforeMutate!(tx, lockedIds)
          : undefined,
        reportExcludeConfidential: opts?.reportExcludeConfidential,
        isConfidentialRootIds: opts?.isConfidentialRootIds
          ? (rootIds) => opts.isConfidentialRootIds!(tx, rootIds)
          : undefined,
      });
      if (collected.deletedIds.length > 0 && this.eventBus) {
        await this.eventBus.emit(
          tx,
          FILE_EVENTS.PURGED,
          { fileIds: collected.deletedIds, actorId, freedBytes: collected.freedBytes },
          { actorId, aggregateType: 'file', aggregateId: collected.deletedIds[0] },
        );
        await this.eventBus.emit(
          tx,
          FILE_EVENTS.TEXT_PURGED,
          { fileIds: collected.allDeletedIds },
          { actorId, aggregateType: 'file', aggregateId: collected.deletedIds[0] },
        );
      }
      return collected;
    });
    if (res.allDeletedIds.length > 0) {
      this.trashRepo.invalidateMetaCache(res.allDeletedIds);
    }
    await this.contentBlobs.finalizeDeletingBlobs(res.deletingBlobs, res.legacyKeys);
    return {
      affectedCount: res.deletedIds.length,
      freedBytes: res.freedBytes,
      affectedIds: res.deletedIds,
    };
  }

  /** Мягко отправляет в корзину старую аватарку (оригинал + WebP-дериват) (#1238). */
  async trashAvatar(avatarFileId: string, deletedBy: string | null): Promise<void> {
    const rootId = await this.trashRepo.resolveAvatarRootId(avatarFileId);
    if (!rootId) return;
    await this.trash([rootId], { deletedBy, reason: 'avatar_replaced' });
  }

  /** Пост-коммитная fail-soft уборка осиротевших CAS-блобов и legacy-ключей SILO (#1504). */
  async finalizeDeletingBlobs(
    deletingBlobs: readonly DeletingBlobRef[],
    legacyKeys: readonly string[] = [],
  ): Promise<void> {
    await this.contentBlobs.finalizeDeletingBlobs(deletingBlobs, legacyKeys);
  }

  /** Создаёт независимые копии `FileObject` с новыми `fileId` для изоляции доменов приватности (ADR-0050, #2006). */
  clone(fileIds: readonly string[], ownerId: string): Promise<Map<string, string>> {
    return cloneFileObjects(
      {
        repository: this.repository,
        blobsRepo: {
          lockActiveByIdsInTx: (tx, blobIds) =>
            this.blobsRepo
              ? this.blobsRepo.lockActiveByIdsInTx(tx, blobIds)
              : Promise.resolve(new Map()),
        },
        txRunner: this.txRunner,
        get: (id) => this.get(id),
        save: (input, stream) => this.save(input, stream),
        remove: (ids) => this.remove(ids),
        warn: (meta, msg) => this.logger?.warn(meta, msg),
      },
      fileIds,
      ownerId,
    );
  }
}
