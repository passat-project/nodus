import { Injectable } from '@nestjs/common';
import type { StorageDeleteReason } from '@nodus/contracts';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { FilesRepository } from '../files.repository.js';
import { collectDeletionCandidates } from './blob-cleanup.util.js';
import { FileBlobsRepository, type DeletingBlobRef } from './file-blobs.repository.js';

/** Срок хранения файлов в единой 30-дневной корзине (#1238). */
export const STORAGE_TRASH_RETENTION_DAYS = 30;

/** Результат транзакционного удаления файлов для пост-коммитной уборки SILO (#1504). */
export interface CollectAndDeleteResult {
  /** CAS-блобы, переведённые в `state = 'deleting'` (у них больше нет ссылок). */
  deletingBlobs: DeletingBlobRef[];
  /** Физические ключи legacy-файлов (`blob_id IS NULL`), подлежащие удалению. */
  legacyKeys: string[];
  deletedIds: string[];
  allDeletedIds: string[];
  /** Реальные физически освобождаемые байты (только осиротевшие блобы + legacy). */
  freedBytes: number;
}

/**
 * Репозиторий операций 30-дневной корзины (#1238, #1504):
 * все мутации берут `ORDER BY id FOR UPDATE`, переводят 0-ссылочные CAS-блобы
 * в `state = 'deleting'` в порядке `file_objects → file_blobs` и делегируют
 * пост-коммитный сброс `metaCache` вызывающему (фикс F3).
 */
@Injectable()
export class FilesTrashRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly filesRepo: FilesRepository,
    private readonly blobsRepo: FileBlobsRepository,
  ) {}

  /** Сбрасывает LRU-кэш метаданных файлов (вызывать СТРОГО ПОСЛЕ COMMIT, фикс F3). */
  invalidateMetaCache(ids: readonly string[]): void {
    this.filesRepo.invalidateMetaCache(ids);
  }

  /**
   * Мягко отправляет корневые файлы и их дочерние дериваты (`derivedFrom`) в корзину,
   * одновременно удаляя кэш текста/OCR. При передаче `beforeMutate` проверка замков/прав
   * выполняется под тем же `FOR UPDATE`-замком (защита от TOCTOU).
   */
  async trashFiles(
    tx: TransactionClient,
    fileIds: readonly string[],
    opts: {
      deletedBy: string | null;
      reason: StorageDeleteReason;
      beforeMutate?: (lockedIds: string[]) => Promise<string[] | void>;
    },
  ): Promise<{
    affectedIds: string[];
    derivedIds: string[];
    allIds: string[];
    freedBytes: number;
  }> {
    const unique = [...new Set(fileIds)];
    if (unique.length === 0) {
      return { affectedIds: [], derivedIds: [], allIds: [], freedBytes: 0 };
    }

    const locked = await tx.$queryRaw<Array<{ id: string; size: number }>>(Prisma.sql`
      SELECT id, size FROM file_objects
      WHERE id = ANY(${unique}::uuid[])
        AND derived_from IS NULL
        AND deleted_at IS NULL
      ORDER BY id
      FOR UPDATE
    `);
    if (locked.length === 0) {
      return { affectedIds: [], derivedIds: [], allIds: [], freedBytes: 0 };
    }

    const lockedIds = locked.map((r) => r.id);
    let affectedIds = lockedIds;
    if (opts.beforeMutate) {
      const selected = await opts.beforeMutate(lockedIds);
      if (Array.isArray(selected)) {
        const lockedSet = new Set(lockedIds);
        affectedIds = [...new Set(selected.filter((id) => lockedSet.has(id)))];
      }
    }
    if (affectedIds.length === 0) {
      return { affectedIds: [], derivedIds: [], allIds: [], freedBytes: 0 };
    }
    const affectedSet = new Set(affectedIds);

    const derived = await tx.fileObject.findMany({
      where: { derivedFrom: { in: affectedIds }, deletedAt: null },
      select: { id: true, size: true },
    });
    const derivedIds = derived.map((d) => d.id);
    const allIds = [...affectedIds, ...derivedIds];

    const now = new Date();
    await tx.fileObject.updateMany({
      where: { id: { in: allIds }, deletedAt: null },
      data: { deletedAt: now, deletedBy: opts.deletedBy, deletedReason: opts.reason },
    });

    // Стираем извлечённый текст и OCR под тем же FOR UPDATE-замком.
    await tx.fileTextPage.deleteMany({ where: { fileId: { in: allIds } } });
    await tx.fileTextExtract.deleteMany({ where: { fileId: { in: allIds } } });

    const [versionsAgg, derivativesAgg] = await Promise.all([
      tx.fileVersion.aggregate({
        where: { fileObjectId: { in: affectedIds } },
        _sum: { size: true },
      }),
      tx.fileDerivative.aggregate({
        where: { fileObjectId: { in: affectedIds }, status: 'ready' },
        _sum: { size: true },
      }),
    ]);

    const versionsBytes = Number(versionsAgg._sum.size ?? 0);
    const derivBytes =
      Number(derivativesAgg._sum.size ?? 0) + derived.reduce((acc, d) => acc + d.size, 0);
    const originalsBytes = locked.reduce(
      (acc, r) => (affectedSet.has(r.id) ? acc + r.size : acc),
      0,
    );
    const freedBytes = Math.max(originalsBytes, versionsBytes) + derivBytes;

    return { affectedIds, derivedIds, allIds, freedBytes };
  }

  /**
   * Восстанавливает корневые файлы и их дочерние дериваты (`derivedFrom` — миниатюры)
   * из 30-дневной корзины под `ORDER BY id FOR UPDATE`.
   * Возвращает также `allIds` для пост-коммитного сброса `metaCache` (фикс F3).
   */
  async restoreFiles(
    tx: TransactionClient,
    fileIds: readonly string[],
    opts?: { beforeMutate?: (lockedIds: string[]) => Promise<void> },
  ): Promise<{ affectedIds: string[]; allIds: string[]; restoredBytes: number }> {
    const unique = [...new Set(fileIds)];
    if (unique.length === 0) return { affectedIds: [], allIds: [], restoredBytes: 0 };

    const locked = await tx.$queryRaw<Array<{ id: string; size: number }>>(Prisma.sql`
      SELECT id, size FROM file_objects
      WHERE id = ANY(${unique}::uuid[])
        AND derived_from IS NULL
        AND deleted_at IS NOT NULL
      ORDER BY id
      FOR UPDATE
    `);
    if (locked.length === 0) return { affectedIds: [], allIds: [], restoredBytes: 0 };

    const affectedIds = locked.map((r) => r.id);
    if (opts?.beforeMutate) await opts.beforeMutate(affectedIds);

    const derived = await tx.fileObject.findMany({
      where: { derivedFrom: { in: affectedIds }, deletedAt: { not: null } },
      select: { id: true, size: true },
    });
    const allIds = [...affectedIds, ...derived.map((d) => d.id)];

    await tx.fileObject.updateMany({
      where: { id: { in: allIds } },
      data: { deletedAt: null, deletedBy: null, deletedReason: null },
    });

    const restoredBytes =
      locked.reduce((acc, r) => acc + r.size, 0) + derived.reduce((acc, d) => acc + d.size, 0);
    return { affectedIds, allIds, restoredBytes };
  }

  /**
   * Выбирает пачку просроченных корневых файлов корзины старше `retentionDays` под
   * `FOR UPDATE SKIP LOCKED`, исключая уже пропущенные защищённые `skipIds`.
   */
  async lockExpiredTrashBatch(
    tx: TransactionClient,
    retentionDays = STORAGE_TRASH_RETENTION_DAYS,
    limit = 100,
    skipIds: readonly string[] = [],
  ): Promise<string[]> {
    const skipClause =
      skipIds.length > 0 ? Prisma.sql`AND NOT (id = ANY(${skipIds}::uuid[]))` : Prisma.empty;
    const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM file_objects
      WHERE deleted_at IS NOT NULL
        AND derived_from IS NULL
        AND deleted_at < NOW() - make_interval(days => ${retentionDays})
        ${skipClause}
      ORDER BY id
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    `);
    return rows.map((r) => r.id);
  }

  /**
   * Выбирает пачку корневых файлов корзины для ручного «Очистить корзину»
   * под `FOR UPDATE SKIP LOCKED`, пропуская защищённые/конфиденциальные `skipIds`.
   */
  async lockAllTrashBatch(
    tx: TransactionClient,
    limit = 200,
    skipIds: readonly string[] = [],
  ): Promise<string[]> {
    const skipClause =
      skipIds.length > 0 ? Prisma.sql`AND NOT (id = ANY(${skipIds}::uuid[]))` : Prisma.empty;
    const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM file_objects
      WHERE deleted_at IS NOT NULL
        AND derived_from IS NULL
        ${skipClause}
      ORDER BY id
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    `);
    return rows.map((r) => r.id);
  }

  /**
   * Удаляет строки `file_objects` (включая версии, производные и `derivedFrom`),
   * переводит осиротевшие CAS-блобы в `state = 'deleting'` в порядке `file_objects → file_blobs`
   * и возвращает реальные освобождённые байты + данные для пост-коммитной уборки SILO (#1504).
   */
  async collectAndDeleteInTx(
    tx: TransactionClient,
    fileIds: readonly string[],
    opts?: {
      onlyTrashed?: boolean;
      onlyRoots?: boolean;
      beforeMutate?: (lockedIds: string[]) => Promise<string[]>;
      /** Для админа без `correspondence.view_confidential`: не палить удержание блоба скрытым письмом в `freedBytes`. */
      reportExcludeConfidential?: boolean;
      /** Must-be-fresh проверка конфиденциальных корней (закрывает неиндексированные файлы и миниатюры). */
      isConfidentialRootIds?: (rootIds: string[]) => Promise<Set<string>>;
    },
  ): Promise<CollectAndDeleteResult> {
    const empty: CollectAndDeleteResult = {
      deletingBlobs: [],
      legacyKeys: [],
      deletedIds: [],
      allDeletedIds: [],
      freedBytes: 0,
    };
    const unique = [...new Set(fileIds)];
    if (unique.length === 0) return empty;

    const onlyRoots = opts?.onlyRoots ?? true;
    const rootClause = onlyRoots ? Prisma.sql`AND derived_from IS NULL` : Prisma.empty;
    const trashedClause = opts?.onlyTrashed ? Prisma.sql`AND deleted_at IS NOT NULL` : Prisma.empty;

    const locked = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM file_objects
      WHERE id = ANY(${unique}::uuid[])
        ${rootClause}
        ${trashedClause}
      ORDER BY id
      FOR UPDATE
    `);
    let ids = locked.map((r) => r.id);
    if (ids.length === 0) return empty;

    if (opts?.beforeMutate) {
      ids = await opts.beforeMutate(ids);
      if (ids.length === 0) return empty;
    }

    const derivedRows = await tx.fileObject.findMany({
      where: { derivedFrom: { in: ids } },
      select: { id: true },
    });
    const allDeletedIds = [...new Set([...ids, ...derivedRows.map((c) => c.id)])];

    // Блокируем дочерние дериваты тоже, чтобы избежать пересечения с параллельным remove([thumbId]).
    const derivedOnlyIds = allDeletedIds.filter((id) => !ids.includes(id)).sort();
    if (derivedOnlyIds.length > 0) {
      await tx.$queryRaw(Prisma.sql`
        SELECT id FROM file_objects WHERE id = ANY(${derivedOnlyIds}::uuid[]) ORDER BY id FOR UPDATE
      `);
    }

    const [objects, derivatives] = await Promise.all([
      tx.fileObject.findMany({
        where: { id: { in: allDeletedIds } },
        select: {
          id: true,
          key: true,
          blobId: true,
          size: true,
          versions: { select: { key: true, blobId: true, size: true } },
        },
      }),
      tx.fileDerivative.findMany({
        where: { fileObjectId: { in: allDeletedIds }, key: { not: null } },
        select: { key: true, blobId: true, size: true },
      }),
    ]);

    const { candidateBlobIds, legacyKeySizes } = collectDeletionCandidates(objects, derivatives);

    await tx.fileObject.deleteMany({ where: { id: { in: allDeletedIds } } });
    const deletingBlobs = await this.blobsRepo.markOrphanedBlobsDeletingInTx(tx, candidateBlobIds);

    let freedBytes = deletingBlobs.reduce((acc, b) => acc + b.size, 0);
    if (opts?.reportExcludeConfidential && candidateBlobIds.size > deletingBlobs.length) {
      const deletedSet = new Set(deletingBlobs.map((b) => b.id));
      const retained = [...candidateBlobIds].filter((id) => !deletedSet.has(id));
      freedBytes += await this.blobsRepo.sumBytesWithoutVisibleRefsInTx(
        tx,
        retained,
        opts.isConfidentialRootIds,
      );
    }
    for (const legacySize of legacyKeySizes.values()) freedBytes += legacySize;

    return {
      deletingBlobs,
      legacyKeys: [...legacyKeySizes.keys()],
      deletedIds: ids,
      allDeletedIds,
      freedBytes,
    };
  }

  /** Возвращает корневой id для аватарки (если передан WebP-дериват — id его оригинала). */
  async resolveAvatarRootId(avatarFileId: string): Promise<string | null> {
    const row = await this.prisma.fileObject.findFirst({
      where: { id: avatarFileId, deletedAt: null },
      select: { id: true, derivedFrom: true },
    });
    if (!row) return null;
    return row.derivedFrom ?? row.id;
  }
}
