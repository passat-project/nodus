import { Injectable } from '@nestjs/common';
import type { StorageDeleteReason } from '@nodus/contracts';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { FilesRepository } from '../files.repository.js';

/** Срок хранения файлов в единой 30-дневной корзине (#1238). */
export const STORAGE_TRASH_RETENTION_DAYS = 30;

/**
 * Репозиторий операций 30-дневной корзины и сжатия старых версий (#1238):
 * все мутации берут `ORDER BY id FOR UPDATE` строго по корневым строкам
 * (`derived_from IS NULL`), сериализуются с `OfficeCallbackService.lockForSave`,
 * фоновым OCR и ночным `FilesTrashPurgeSweeper`.
 */
@Injectable()
export class FilesTrashRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly filesRepo: FilesRepository,
  ) {}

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
      beforeMutate?: (lockedIds: string[]) => Promise<void>;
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

    const affectedIds = locked.map((r) => r.id);
    if (opts.beforeMutate) await opts.beforeMutate(affectedIds);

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
    const originalsBytes = locked.reduce((acc, r) => acc + r.size, 0);
    const freedBytes = Math.max(originalsBytes, versionsBytes) + derivBytes;

    this.filesRepo.invalidateMetaCache(allIds);
    return { affectedIds, derivedIds, allIds, freedBytes };
  }

  /**
   * Восстанавливает корневые файлы и их дочерние дериваты (`derivedFrom` — миниатюры)
   * из 30-дневной корзины под `ORDER BY id FOR UPDATE`.
   */
  async restoreFiles(
    tx: TransactionClient,
    fileIds: readonly string[],
    opts?: { beforeMutate?: (lockedIds: string[]) => Promise<void> },
  ): Promise<{ affectedIds: string[]; restoredBytes: number }> {
    const unique = [...new Set(fileIds)];
    if (unique.length === 0) return { affectedIds: [], restoredBytes: 0 };

    const locked = await tx.$queryRaw<Array<{ id: string; size: number }>>(Prisma.sql`
      SELECT id, size FROM file_objects
      WHERE id = ANY(${unique}::uuid[])
        AND derived_from IS NULL
        AND deleted_at IS NOT NULL
      ORDER BY id
      FOR UPDATE
    `);
    if (locked.length === 0) return { affectedIds: [], restoredBytes: 0 };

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
    this.filesRepo.invalidateMetaCache(allIds);
    return { affectedIds, restoredBytes };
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
   * Собирает ключи S3, байты и строки (оригиналы + версии + производные + `derivedFrom`)
   * и удаляет их внутри транзакции. `onlyTrashed: true` гарантирует, что активный или
   * только что восстановленный файл не может быть уничтожен через эндпоинты корзины.
   */
  async collectAndDeleteInTx(
    tx: TransactionClient,
    fileIds: readonly string[],
    opts?: {
      onlyTrashed?: boolean;
      onlyRoots?: boolean;
      beforeMutate?: (lockedIds: string[]) => Promise<string[]>;
    },
  ): Promise<{
    keys: string[];
    deletedIds: string[];
    allDeletedIds: string[];
    freedBytes: number;
  }> {
    const unique = [...new Set(fileIds)];
    if (unique.length === 0) {
      return { keys: [], deletedIds: [], allDeletedIds: [], freedBytes: 0 };
    }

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
    if (ids.length === 0) {
      return { keys: [], deletedIds: [], allDeletedIds: [], freedBytes: 0 };
    }

    if (opts?.beforeMutate) {
      ids = await opts.beforeMutate(ids);
      if (ids.length === 0) {
        return { keys: [], deletedIds: [], allDeletedIds: [], freedBytes: 0 };
      }
    }

    const objects = await tx.fileObject.findMany({
      where: { id: { in: ids } },
      select: { id: true, key: true, size: true, versions: { select: { key: true, size: true } } },
    });
    const [derivatives, derived] = await Promise.all([
      tx.fileDerivative.findMany({
        where: { fileObjectId: { in: ids }, key: { not: null } },
        select: { key: true, size: true },
      }),
      tx.fileObject.findMany({
        where: { derivedFrom: { in: ids } },
        select: {
          id: true,
          key: true,
          size: true,
          versions: { select: { key: true, size: true } },
        },
      }),
    ]);

    const keys = new Set<string>();
    let freedBytes = 0;
    for (const obj of [...objects, ...derived]) {
      keys.add(obj.key);
      if (obj.versions.length > 0) {
        for (const v of obj.versions) {
          keys.add(v.key);
          freedBytes += v.size;
        }
      } else {
        freedBytes += obj.size;
      }
    }
    for (const d of derivatives) {
      if (d.key) keys.add(d.key);
      freedBytes += d.size;
    }

    const allDeletedIds = [...ids, ...derived.map((c) => c.id)];
    await tx.fileObject.deleteMany({ where: { id: { in: allDeletedIds } } });
    this.filesRepo.invalidateMetaCache(allDeletedIds);
    return { keys: [...keys], deletedIds: ids, allDeletedIds, freedBytes };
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
