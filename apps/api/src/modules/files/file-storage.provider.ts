import { Inject, Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { ErrorCode, FILE_EVENTS, type StorageDeleteReason } from '@nodus/contracts';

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
import { FilesTrashRepository } from './storage/files-trash.repository.js';
import { MinioStorageDriver } from './storage/minio-storage.driver.js';

/** Заменяет расширение имени файла на `.pdf` для отдачи PDF-производной. */
function pdfDerivativeFileName(originalName: string): string {
  const safe = safeFileName(originalName);
  const dot = safe.lastIndexOf('.');
  const base = dot > 0 ? safe.slice(0, dot) : safe;
  return `${base}.pdf`;
}

/**
 * Реализация порта FILE_STORAGE (ADR-0013): сохранение — стрим в MinIO, затем
 * file_objects + file_versions (v1) в БД. Порядок «объект раньше строки»:
 * незаписанная строка после сбоя БД оставляет объект-сироту (уборка — фаза 2),
 * зато строка никогда не ссылается на несуществующий объект.
 */
@Injectable()
export class FileStorageProvider implements FileStorage {
  constructor(
    private readonly driver: MinioStorageDriver,
    private readonly repository: FilesRepository,
    private readonly derivatives: DerivativesRepository,
    @Inject(FILES_CONFIG) private readonly config: FilesConfig,
    @Optional() private readonly trashRepo?: FilesTrashRepository,
    @Optional() private readonly txRunner?: TransactionRunner,
    @Optional() private readonly eventBus?: EventBus,
  ) {}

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
    // Имя и mime — клиентские (multipart): санитизируем при сохранении, чтобы
    // заголовки отдачи/вложения и метаданные хранилища не ломались длиной,
    // управляющими символами или не-форматом (security-ревью #1005).
    const name = safeFileName(input.name);
    const mime = safeContentType(input.mime);
    // Ключ = детерминированная функция id: без санитизации имён (исходное имя
    // живёт в БД), карантинный префикс quarantine/ — фаза 2 (сканер).
    const key = `files/${fileId}`;
    const { bytes } = await this.driver.put(key, input.size, mime, content);
    if (bytes !== input.size) {
      // Обрыв/подмена размера: объект не храним, ссылку не выдаём.
      await this.driver.remove([key]);
      throw new DomainException(
        ErrorCode.FILE_SIZE_MISMATCH,
        'Streamed bytes do not match declared size',
        { declared: input.size, streamed: bytes },
      );
    }

    await this.repository.createWithVersion({
      id: fileId,
      ownerId: input.ownerId,
      bucket: this.config.bucket,
      key,
      name,
      mime,
      size: input.size,
      derivedFrom: input.derivedFrom ?? null,
    });
    return { fileId };
  }

  async get(fileId: string): Promise<FileStorageContent | null> {
    const row = await this.repository.findById(fileId);
    if (!row) return null;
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
    if (!row) return null;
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

  async remove(fileIds: string[]): Promise<void> {
    const { keys, ids } = await this.repository.findForRemoval(fileIds);
    // Даже при сбое MinIO строки БД (и каскадом file_text_pages/file_text_extracts)
    // обязаны быть удалены, чтобы конфиденциальный текст не завис at rest (#1264).
    try {
      await this.driver.remove(keys);
    } finally {
      await this.repository.deleteMany(ids);
    }
  }

  /** Переносит файлы (вместе с дочерними дериватами) в 30-дневную корзину (#1238). */
  async trash(
    fileIds: string[],
    opts: {
      deletedBy: string | null;
      reason: StorageDeleteReason;
      beforeMutate?: (tx: TransactionClient, lockedIds: string[]) => Promise<void>;
    },
  ): Promise<{ affectedCount: number; freedBytes: number; affectedIds: string[] }> {
    if (!this.trashRepo || !this.txRunner) {
      throw new Error('FilesTrashRepository/TransactionRunner are required for trash()');
    }
    const result = await this.txRunner.run(async (tx) => {
      const res = await this.trashRepo!.trashFiles(tx, fileIds, {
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
          { fileIds: res.affectedIds, reason: opts.reason, deletedBy: opts.deletedBy },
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
    return {
      affectedCount: result.affectedIds.length,
      freedBytes: result.freedBytes,
      affectedIds: result.affectedIds,
    };
  }

  /** Восстанавливает файлы (и дочерние дериваты) из 30-дневной корзины (#1238). */
  async restore(
    fileIds: string[],
    actorId: string | null = null,
    opts?: { beforeMutate?: (tx: TransactionClient, lockedIds: string[]) => Promise<void> },
  ): Promise<{ affectedCount: number; restoredBytes: number; affectedIds: string[] }> {
    if (!this.trashRepo || !this.txRunner) {
      throw new Error('FilesTrashRepository/TransactionRunner are required for restore()');
    }
    const result = await this.txRunner.run(async (tx) => {
      const res = await this.trashRepo!.restoreFiles(tx, fileIds, {
        beforeMutate: opts?.beforeMutate
          ? (lockedIds) => opts.beforeMutate!(tx, lockedIds)
          : undefined,
      });
      if (res.affectedIds.length > 0 && this.eventBus) {
        await this.eventBus.emit(
          tx,
          FILE_EVENTS.RESTORED,
          { fileIds: res.affectedIds, restoredBy: actorId },
          { actorId, aggregateType: 'file', aggregateId: res.affectedIds[0] },
        );
      }
      return res;
    });
    return {
      affectedCount: result.affectedIds.length,
      restoredBytes: result.restoredBytes,
      affectedIds: result.affectedIds,
    };
  }

  /** Физически удаляет файлы (SILO + БД) и публикует `file.purged` + `file.text_purged` (#1238). */
  async purgePermanently(
    fileIds: string[],
    actorId: string | null = null,
    opts?: {
      onlyTrashed?: boolean;
      beforeMutate?: (tx: TransactionClient, lockedIds: string[]) => Promise<string[]>;
    },
  ): Promise<{ affectedCount: number; freedBytes: number; affectedIds: string[] }> {
    if (!this.trashRepo || !this.txRunner) {
      throw new Error('FilesTrashRepository/TransactionRunner are required for purgePermanently()');
    }
    const res = await this.txRunner.run(async (tx) => {
      const collected = await this.trashRepo!.collectAndDeleteInTx(tx, fileIds, {
        onlyTrashed: opts?.onlyTrashed,
        onlyRoots: true,
        beforeMutate: opts?.beforeMutate
          ? (lockedIds) => opts.beforeMutate!(tx, lockedIds)
          : undefined,
      });
      if (collected.deletedIds.length > 0 && this.eventBus) {
        await this.eventBus.emit(
          tx,
          FILE_EVENTS.PURGED,
          { fileIds: collected.deletedIds, purgedBy: actorId },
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
    if (res.keys.length > 0) {
      // Физическое удаление объектов из SILO после коммита БД; при временном сбое
      // MinIO объекты подберёт 2-шаговая сверка сирот бакета (`s3-scan`).
      await this.driver.remove(res.keys).catch(() => undefined);
    }
    return {
      affectedCount: res.deletedIds.length,
      freedBytes: res.freedBytes,
      affectedIds: res.deletedIds,
    };
  }

  /** Мягко отправляет в корзину старую аватарку (оригинал + WebP-дериват) (#1238). */
  async trashAvatar(avatarFileId: string, deletedBy: string | null): Promise<void> {
    if (!this.trashRepo || !this.txRunner) return;
    const rootId = await this.trashRepo.resolveAvatarRootId(avatarFileId);
    if (!rootId) return;
    await this.trash([rootId], { deletedBy, reason: 'avatar_replaced' });
  }

  /** Удаление физических ключей в SILO после коммита транзакции БД (fail-soft). */
  async removeKeysBestEffort(keys: readonly string[]): Promise<void> {
    if (keys.length === 0) return;
    await this.driver.remove([...keys]).catch(() => undefined);
  }
}
