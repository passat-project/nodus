import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { sqlUsageVisible, type StorageVisibilityScope } from '../admin/storage-privacy.util.js';
import { FileBlobsRepository, type DeletingBlobRef } from './file-blobs.repository.js';

/** Результат транзакционного прореживания промежуточных версий ONLYOFFICE (#1504). */
export interface PruneOldVersionsResult {
  /** Осиротевшие CAS-блобы, переведённые в `state = 'deleting'`. */
  deletingBlobs: DeletingBlobRef[];
  /** Физические ключи legacy-версий/дериватов (`blob_id IS NULL`), подлежащие удалению. */
  legacyKeys: string[];
  affectedCount: number;
  /** Сколько корневых `file_objects` обработано в этом батче (для остановки цикла). */
  fetchedRoots: number;
  /** Реальные физически освобождаемые байты (с учётом профиля видимости `visibilityScope`). */
  freedBytes: number;
}

/** Размер одного батча корневых `file_objects` при прореживании версий. */
export const PRUNE_VERSIONS_BATCH_LIMIT = 200;

/**
 * Репозиторий сжатия промежуточных версий ONLYOFFICE (#1238, #1504):
 * лочит батч `file_objects` через `EXISTS (...) ORDER BY fo.id LIMIT ... FOR UPDATE SKIP LOCKED`,
 * выполняет батчевую очистку без N+1 (фикс N2) и переводит освободившиеся CAS-блобы в `deleting`.
 */
@Injectable()
export class FilesVersionsPruneRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly blobsRepo: FileBlobsRepository,
  ) {}

  /**
   * Считает число удаляемых промежуточных версий ONLYOFFICE и реально освобождаемый объём
   * с учётом раздельных доменов приватности `scope` (#1709).
   */
  async summarizeOldVersions(
    scopeOrFlag: StorageVisibilityScope | boolean = true,
  ): Promise<{ count: number; bytes: number }> {
    const vis = sqlUsageVisible('fui_v', scopeOrFlag);
    // Fail-closed по корню COALESCE(derived_from, id): скрывает неиндексированные и дочерние файлы.
    const confFo = Prisma.sql`AND EXISTS (SELECT 1 FROM file_usage_index fui_v WHERE fui_v.file_id = COALESCE(fo.derived_from, fo.id) AND ${vis})`;
    const confFo2 = Prisma.sql`AND EXISTS (SELECT 1 FROM file_usage_index fui_v WHERE fui_v.file_id = COALESCE(fo2.derived_from, fo2.id) AND ${vis})`;
    const [countRows, casRows, legacyRows] = await Promise.all([
      this.prisma.$queryRaw<Array<{ cnt: bigint }>>(Prisma.sql`
        SELECT COUNT(*)::bigint AS cnt
        FROM file_versions fv
        INNER JOIN file_objects fo ON fo.id = fv.file_object_id
        WHERE fo.deleted_at IS NULL
          AND fo.derived_from IS NULL
          AND fv.version < fo.version
          ${confFo}
      `),
      // Уникальные CAS-блобы, используемые только старыми версиями/дериватами живых корневых файлов.
      this.prisma.$queryRaw<Array<{ bytes: bigint }>>(Prisma.sql`
        WITH old_blob_ids AS (
          SELECT DISTINCT fv.blob_id AS id
          FROM file_versions fv
          INNER JOIN file_objects fo ON fo.id = fv.file_object_id
          WHERE fo.deleted_at IS NULL
            AND fo.derived_from IS NULL
            AND fv.version < fo.version
            AND fv.blob_id IS NOT NULL
            ${confFo}
          UNION
          SELECT DISTINCT fd.blob_id AS id
          FROM file_derivatives fd
          INNER JOIN file_objects fo ON fo.id = fd.file_object_id
          WHERE fo.deleted_at IS NULL
            AND fo.derived_from IS NULL
            AND fd.version < fo.version
            AND fd.blob_id IS NOT NULL
            ${confFo}
        )
        SELECT COALESCE(SUM(fb.size), 0)::bigint AS bytes
        FROM file_blobs fb
        INNER JOIN old_blob_ids ob ON ob.id = fb.id
        WHERE fb.state = 'active'
          AND NOT EXISTS (SELECT 1 FROM file_objects fo2 WHERE fo2.blob_id = fb.id ${confFo2})
          AND NOT EXISTS (
            SELECT 1 FROM file_versions fv2
            INNER JOIN file_objects fo2 ON fo2.id = fv2.file_object_id
            WHERE fv2.blob_id = fb.id
              ${confFo2}
              AND NOT (fo2.deleted_at IS NULL AND fo2.derived_from IS NULL AND fv2.version < fo2.version)
          )
          AND NOT EXISTS (
            SELECT 1 FROM file_derivatives fd2
            INNER JOIN file_objects fo2 ON fo2.id = fd2.file_object_id
            WHERE fd2.blob_id = fb.id
              ${confFo2}
              AND NOT (fo2.deleted_at IS NULL AND fo2.derived_from IS NULL AND fd2.version < fo2.version)
          )
      `),
      // Уникальные legacy-ключи (`blob_id IS NULL`), не совпадающие с текущим `fo.key`.
      this.prisma.$queryRaw<Array<{ bytes: bigint }>>(Prisma.sql`
        WITH legacy_old AS (
          SELECT fv.key, MAX(fv.size)::bigint AS size
          FROM file_versions fv
          INNER JOIN file_objects fo ON fo.id = fv.file_object_id
          WHERE fo.deleted_at IS NULL
            AND fo.derived_from IS NULL
            AND fv.version < fo.version
            AND fv.blob_id IS NULL
            AND fv.key <> fo.key
            ${confFo}
          GROUP BY fv.key
          UNION ALL
          SELECT fd.key, MAX(fd.size)::bigint AS size
          FROM file_derivatives fd
          INNER JOIN file_objects fo ON fo.id = fd.file_object_id
          WHERE fo.deleted_at IS NULL
            AND fo.derived_from IS NULL
            AND fd.version < fo.version
            AND fd.blob_id IS NULL
            AND fd.key IS NOT NULL
            AND fd.key <> fo.key
            ${confFo}
          GROUP BY fd.key
        ),
        dedup_legacy AS (
          SELECT key, MAX(size)::bigint AS size FROM legacy_old GROUP BY key
        )
        SELECT COALESCE(SUM(size), 0)::bigint AS bytes FROM dedup_legacy
      `),
    ]);

    return {
      count: Number(countRows[0]?.cnt ?? 0),
      bytes: Number(casRows[0]?.bytes ?? 0) + Number(legacyRows[0]?.bytes ?? 0),
    };
  }

  /**
   * Батчево удаляет промежуточные версии (`version < file_objects.version`) и их старые
   * производные для не более `batchLimit` корневых файлов под `EXISTS (...) FOR UPDATE SKIP LOCKED`,
   * затем переводит осиротевшие CAS-блобы в `state = 'deleting'` в порядке `file_objects → file_blobs`.
   */
  async pruneOldVersionsInTx(
    tx: TransactionClient,
    opts?: {
      batchLimit?: number;
      visibilityScope?: StorageVisibilityScope | boolean;
      reportExcludeConfidential?: boolean;
      skipIds?: readonly string[];
      /** Must-be-fresh фильтр кандидатов под тем же `FOR UPDATE` (исключает скрытые домены). */
      beforePrune?: (lockedIds: string[]) => Promise<string[]>;
      /** Must-be-fresh проверка оставшихся ссылок на блобы для анти-оракула `freedBytes`. */
      isConfidentialRootIds?: (rootIds: string[]) => Promise<Set<string>>;
    },
  ): Promise<PruneOldVersionsResult> {
    const empty: PruneOldVersionsResult = {
      deletingBlobs: [],
      legacyKeys: [],
      affectedCount: 0,
      fetchedRoots: 0,
      freedBytes: 0,
    };
    const limit = opts?.batchLimit ?? PRUNE_VERSIONS_BATCH_LIMIT;
    const scopeOrFlag =
      opts?.visibilityScope !== undefined
        ? opts.visibilityScope
        : opts?.reportExcludeConfidential
          ? false
          : undefined;
    const confClause =
      scopeOrFlag !== undefined
        ? opts?.beforePrune
          ? Prisma.sql`AND NOT EXISTS (SELECT 1 FROM file_usage_index fui WHERE fui.file_id = fo.id AND NOT (${sqlUsageVisible('fui', scopeOrFlag)}))`
          : Prisma.sql`AND EXISTS (SELECT 1 FROM file_usage_index fui WHERE fui.file_id = fo.id AND ${sqlUsageVisible('fui', scopeOrFlag)})`
        : Prisma.empty;
    const skipClause =
      opts?.skipIds && opts.skipIds.length > 0
        ? Prisma.sql`AND NOT (fo.id = ANY(${[...opts.skipIds]}::uuid[]))`
        : Prisma.empty;

    // Полусоединение EXISTS (без DISTINCT) валидно с FOR UPDATE в PostgreSQL 18.
    const candidates = await tx.$queryRaw<Array<{ id: string; version: number; key: string }>>(
      Prisma.sql`
        SELECT fo.id, fo.version, fo.key
        FROM file_objects fo
        WHERE fo.deleted_at IS NULL
          AND fo.derived_from IS NULL
          ${confClause}
          ${skipClause}
          AND EXISTS (
            SELECT 1 FROM file_versions fv
            WHERE fv.file_object_id = fo.id AND fv.version < fo.version
          )
        ORDER BY fo.id
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      `,
    );
    if (candidates.length === 0) return empty;

    let fileIds = candidates.map((c) => c.id);
    if (opts?.beforePrune) {
      fileIds = await opts.beforePrune(fileIds);
      if (fileIds.length === 0) {
        return { ...empty, fetchedRoots: candidates.length };
      }
    }
    const currentKeyByFileId = new Map(candidates.map((c) => [c.id, c.key]));

    // Батчевая выборка всех старых версий и производных без N+1 цикла (фикс N2).
    const [oldVersions, oldDerivs] = await Promise.all([
      tx.$queryRaw<
        Array<{
          id: string;
          file_object_id: string;
          key: string;
          blob_id: string | null;
          size: number;
        }>
      >(Prisma.sql`
        SELECT fv.id, fv.file_object_id, fv.key, fv.blob_id, fv.size
        FROM file_versions fv
        INNER JOIN file_objects fo ON fo.id = fv.file_object_id
        WHERE fv.file_object_id = ANY(${fileIds}::uuid[])
          AND fv.version < fo.version
      `),
      tx.$queryRaw<
        Array<{
          id: string;
          file_object_id: string;
          key: string | null;
          blob_id: string | null;
          size: number;
        }>
      >(Prisma.sql`
        SELECT fd.id, fd.file_object_id, fd.key, fd.blob_id, fd.size
        FROM file_derivatives fd
        INNER JOIN file_objects fo ON fo.id = fd.file_object_id
        WHERE fd.file_object_id = ANY(${fileIds}::uuid[])
          AND fd.version < fo.version
      `),
    ]);

    const candidateBlobIds = new Set<string>();
    const legacyKeySizes = new Map<string, number>();

    for (const v of oldVersions) {
      if (v.blob_id) {
        candidateBlobIds.add(v.blob_id);
      } else if (v.key !== currentKeyByFileId.get(v.file_object_id) && !legacyKeySizes.has(v.key)) {
        legacyKeySizes.set(v.key, Number(v.size));
      }
    }
    for (const d of oldDerivs) {
      if (d.blob_id) {
        candidateBlobIds.add(d.blob_id);
      } else if (
        d.key &&
        d.key !== currentKeyByFileId.get(d.file_object_id) &&
        !legacyKeySizes.has(d.key)
      ) {
        legacyKeySizes.set(d.key, Number(d.size));
      }
    }

    if (oldVersions.length > 0) {
      await tx.fileVersion.deleteMany({
        where: { id: { in: oldVersions.map((v) => v.id) } },
      });
    }
    if (oldDerivs.length > 0) {
      await tx.fileDerivative.deleteMany({
        where: { id: { in: oldDerivs.map((d) => d.id) } },
      });
    }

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
      affectedCount: oldVersions.length,
      fetchedRoots: candidates.length,
      freedBytes,
    };
  }
}
