import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../core/database/prisma.service.js';
import { Prisma } from '../../../generated/prisma/client.js';

/** Агрегированные данные корневого `FileObject` для записи в `file_usage_index`. */
export interface RootFileAggRow {
  id: string;
  ownerId: string;
  name: string;
  mime: string;
  size: number;
  versionCount: number;
  versionsBytes: bigint;
  derivativesBytes: bigint;
}

/** Строка upsert проекции `file_usage_index`. */
export interface FileUsageIndexUpsertRow {
  fileId: string;
  ownerId: string;
  source: string;
  category: string;
  contextId: string | null;
  contextLabel: string | null;
  locked: boolean;
  confidential: boolean;
  versionsBytes: bigint;
  derivativesBytes: bigint;
  totalBytes: bigint;
  versionCount: number;
  indexedAt: Date;
}

/**
 * Репозиторий проекции `file_usage_index`, сверки ключей S3 и системной
 * статистики таблиц PostgreSQL (#1238, Repository Pattern).
 */
@Injectable()
export class StorageIndexRepository {
  constructor(private readonly prisma: PrismaService) {}

  async countIndexAndRootFiles(): Promise<{ indexCount: number; filesCount: number }> {
    const [indexCount, filesCount] = await Promise.all([
      this.prisma.fileUsageIndex.count(),
      this.prisma.fileObject.count({ where: { derivedFrom: null } }),
    ]);
    return { indexCount, filesCount };
  }

  async loadRootFilesWithAggregates(onlyIds?: readonly string[]): Promise<RootFileAggRow[]> {
    const filter = onlyIds ? Prisma.sql`AND fo.id = ANY(${onlyIds}::uuid[])` : Prisma.empty;
    return this.prisma.$queryRaw<RootFileAggRow[]>(Prisma.sql`
      SELECT
        fo.id,
        fo.owner_id AS "ownerId",
        fo.name,
        fo.mime,
        fo.size,
        COALESCE(v.cnt, 1)::int AS "versionCount",
        COALESCE(v.sum_bytes, fo.size)::bigint AS "versionsBytes",
        (COALESCE(d.sum_bytes, 0) + COALESCE(c.sum_bytes, 0))::bigint AS "derivativesBytes"
      FROM file_objects fo
      LEFT JOIN (
        SELECT file_object_id, COUNT(*)::int AS cnt, COALESCE(SUM(size), 0)::bigint AS sum_bytes
        FROM file_versions
        GROUP BY file_object_id
      ) v ON v.file_object_id = fo.id
      LEFT JOIN (
        SELECT file_object_id, COALESCE(SUM(size), 0)::bigint AS sum_bytes
        FROM file_derivatives
        WHERE status = 'ready'
        GROUP BY file_object_id
      ) d ON d.file_object_id = fo.id
      LEFT JOIN (
        SELECT derived_from, COALESCE(SUM(size), 0)::bigint AS sum_bytes
        FROM file_objects
        WHERE derived_from IS NOT NULL
        GROUP BY derived_from
      ) c ON c.derived_from = fo.id
      WHERE fo.derived_from IS NULL
      ${filter}
    `);
  }

  async upsertRows(rows: readonly FileUsageIndexUpsertRow[]): Promise<void> {
    if (rows.length === 0) return;
    await this.prisma.$transaction(
      rows.map((r) =>
        this.prisma.fileUsageIndex.upsert({
          where: { fileId: r.fileId },
          create: r,
          update: {
            ownerId: r.ownerId,
            source: r.source,
            category: r.category,
            contextId: r.contextId,
            contextLabel: r.contextLabel,
            locked: r.locked,
            confidential: r.confidential,
            versionsBytes: r.versionsBytes,
            derivativesBytes: r.derivativesBytes,
            totalBytes: r.totalBytes,
            versionCount: r.versionCount,
            indexedAt: r.indexedAt,
          },
        }),
      ),
    );
  }

  async deleteOrphanIndexRows(): Promise<void> {
    await this.prisma.$executeRaw(Prisma.sql`
      DELETE FROM file_usage_index fui
      WHERE NOT EXISTS (
        SELECT 1 FROM file_objects fo
        WHERE fo.id = fui.file_id AND fo.derived_from IS NULL
      )
    `);
  }

  /** Карта `derivedId -> rootId` для проброса принадлежности WebP-дериватов (аватары, #1238). */
  async loadDerivedToRootMap(onlyRootIds?: readonly string[]): Promise<Map<string, string>> {
    const filter = onlyRootIds
      ? Prisma.sql`AND derived_from = ANY(${onlyRootIds}::uuid[])`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<Array<{ id: string; rootId: string }>>(Prisma.sql`
      SELECT id, derived_from AS "rootId"
      FROM file_objects
      WHERE derived_from IS NOT NULL
      ${filter}
    `);
    return new Map(rows.map((r) => [r.id, r.rootId]));
  }

  /** Корневые файлы в корзине, ещё не попавшие в `file_usage_index` (для fail-closed `listTrash`). */
  async findUnindexedTrashedRootIds(limit = 500): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT fo.id
      FROM file_objects fo
      WHERE fo.deleted_at IS NOT NULL
        AND fo.derived_from IS NULL
        AND NOT EXISTS (SELECT 1 FROM file_usage_index fui WHERE fui.file_id = fo.id)
      ORDER BY fo.deleted_at DESC
      LIMIT ${limit}
    `);
    return rows.map((r) => r.id);
  }

  /** Сверка пачки ключей S3 против `file_objects`, `file_versions`, `file_derivatives` и `file_blobs` (#1504). */
  async findKnownS3Keys(keys: readonly string[]): Promise<Set<string>> {
    if (keys.length === 0) return new Set();
    const rows = await this.prisma.$queryRaw<Array<{ key: string }>>(Prisma.sql`
      SELECT key FROM file_objects WHERE key = ANY(${keys}::text[])
      UNION
      SELECT key FROM file_versions WHERE key = ANY(${keys}::text[])
      UNION
      SELECT key FROM file_derivatives WHERE key = ANY(${keys}::text[])
      UNION
      SELECT storage_key AS key FROM file_blobs WHERE storage_key = ANY(${keys}::text[])
    `);
    return new Set(rows.map((r) => r.key));
  }

  /** Суммарный вес PostgreSQL и вес каждой таблицы схемы `public`. */
  async readPgTableSizes(): Promise<{
    totalBytes: number;
    tables: Array<{ relname: string; bytes: number }>;
  }> {
    const [dbSizeRows, tableRows] = await Promise.all([
      this.prisma.$queryRaw<Array<{ bytes: bigint }>>(Prisma.sql`
        SELECT pg_database_size(current_database())::bigint AS bytes
      `),
      this.prisma.$queryRaw<Array<{ relname: string; bytes: bigint }>>(Prisma.sql`
        SELECT relname, pg_total_relation_size(relid)::bigint AS bytes
        FROM pg_stat_user_tables
        WHERE schemaname = 'public'
      `),
    ]);
    return {
      totalBytes: Number(dbSizeRows[0]?.bytes ?? 0),
      tables: tableRows.map((r) => ({ relname: r.relname, bytes: Number(r.bytes) })),
    };
  }
}
