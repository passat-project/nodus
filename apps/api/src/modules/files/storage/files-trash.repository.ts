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
 * все мутации берут `ORDER BY id FOR UPDATE` на `file_objects` для сериализации
 * с `OfficeCallbackService.lockForSave`, фоновым OCR и ночным `TrashPurgeWorker`.
 */
@Injectable()
export class FilesTrashRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly filesRepo: FilesRepository,
  ) {}

  /**
   * Мягко отправляет файлы и их дочерние дериваты (`derivedFrom`) в корзину,
   * одновременно удаляя кэш текста/OCR (`file_text_pages`/`file_text_extracts`).
   */
  async trashFiles(
    tx: TransactionClient,
    fileIds: readonly string[],
    opts: { deletedBy: string | null; reason: StorageDeleteReason },
  ): Promise<{ affectedIds: string[]; derivedIds: string[]; freedBytes: number }> {
    const unique = [...new Set(fileIds)];
    if (unique.length === 0) return { affectedIds: [], derivedIds: [], freedBytes: 0 };

    const locked = await tx.$queryRaw<Array<{ id: string; size: number }>>(Prisma.sql`
      SELECT id, size FROM file_objects
      WHERE id = ANY(${unique}::uuid[]) AND deleted_at IS NULL
      ORDER BY id
      FOR UPDATE
    `);
    if (locked.length === 0) return { affectedIds: [], derivedIds: [], freedBytes: 0 };

    const affectedIds = locked.map((r) => r.id);
    const derived = await tx.fileObject.findMany({
      where: { derivedFrom: { in: affectedIds }, deletedAt: null },
      select: { id: true, size: true },
    });
    const derivedIds = derived.map((d) => d.id);
    const allIds = [...affectedIds, ...derivedIds];

    const now = new Date();
    await tx.fileObject.updateMany({
      where: { id: { in: allIds }, deletedAt: null },
      data: {
        deletedAt: now,
        deletedBy: opts.deletedBy,
        deletedReason: opts.reason,
      },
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
    return { affectedIds, derivedIds, freedBytes };
  }

  /**
   * Восстанавливает файлы и их дочерние дериваты (`derivedFrom` — миниатюры
   * изображений в чате) из 30-дневной корзины под `ORDER BY id FOR UPDATE`.
   */
  async restoreFiles(
    tx: TransactionClient,
    fileIds: readonly string[],
  ): Promise<{ affectedIds: string[]; restoredBytes: number }> {
    const unique = [...new Set(fileIds)];
    if (unique.length === 0) return { affectedIds: [], restoredBytes: 0 };

    const locked = await tx.$queryRaw<Array<{ id: string; size: number }>>(Prisma.sql`
      SELECT id, size FROM file_objects
      WHERE id = ANY(${unique}::uuid[]) AND deleted_at IS NOT NULL
      ORDER BY id
      FOR UPDATE
    `);
    if (locked.length === 0) return { affectedIds: [], restoredBytes: 0 };

    const affectedIds = locked.map((r) => r.id);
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
   * Выбирает пачку просроченных файлов корзины старше `retentionDays` под
   * `FOR UPDATE SKIP LOCKED` (защита от гонки с параллельным `restore`).
   */
  async lockExpiredTrashBatch(
    tx: TransactionClient,
    retentionDays = STORAGE_TRASH_RETENTION_DAYS,
    limit = 100,
  ): Promise<string[]> {
    const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM file_objects
      WHERE deleted_at IS NOT NULL
        AND derived_from IS NULL
        AND deleted_at < NOW() - make_interval(days => ${retentionDays})
      ORDER BY id
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    `);
    return rows.map((r) => r.id);
  }

  /**
   * Выбирает все корневые файлы корзины для ручного «Очистить корзину»
   * (пачками по `limit` с `FOR UPDATE SKIP LOCKED`).
   */
  async lockAllTrashBatch(tx: TransactionClient, limit = 200): Promise<string[]> {
    const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM file_objects
      WHERE deleted_at IS NOT NULL AND derived_from IS NULL
      ORDER BY id
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    `);
    return rows.map((r) => r.id);
  }

  /**
   * Собирает все ключи S3, байты и строки (оригиналы + версии + производные +
   * `derivedFrom`) для физического удаления внутри транзакции.
   */
  async collectAndDeleteInTx(
    tx: TransactionClient,
    fileIds: readonly string[],
  ): Promise<{ keys: string[]; deletedIds: string[]; freedBytes: number }> {
    const unique = [...new Set(fileIds)];
    if (unique.length === 0) return { keys: [], deletedIds: [], freedBytes: 0 };

    const locked = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM file_objects
      WHERE id = ANY(${unique}::uuid[])
      ORDER BY id
      FOR UPDATE
    `);
    const ids = locked.map((r) => r.id);
    if (ids.length === 0) return { keys: [], deletedIds: [], freedBytes: 0 };

    const objects = await tx.fileObject.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        key: true,
        size: true,
        versions: { select: { key: true, size: true } },
      },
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
    for (const obj of objects) {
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
    for (const child of derived) {
      keys.add(child.key);
      if (child.versions.length > 0) {
        for (const v of child.versions) {
          keys.add(v.key);
          freedBytes += v.size;
        }
      } else {
        freedBytes += child.size;
      }
    }

    const allIds = [...ids, ...derived.map((c) => c.id)];
    await tx.fileObject.deleteMany({ where: { id: { in: allIds } } });
    this.filesRepo.invalidateMetaCache(allIds);
    return { keys: [...keys], deletedIds: ids, freedBytes };
  }

  /**
   * Для старой аватарки находит корневой id: если `avatarFileId` является
   * WebP-дериватом (`derivedFrom !== null`), возвращает id оригинала — тогда
   * `trashFiles` мягко отправит в корзину и оригинал, и его WebP-миниатюру.
   */
  async resolveAvatarRootId(avatarFileId: string): Promise<string | null> {
    const row = await this.prisma.fileObject.findFirst({
      where: { id: avatarFileId, deletedAt: null },
      select: { id: true, derivedFrom: true },
    });
    if (!row) return null;
    return row.derivedFrom ?? row.id;
  }
}
