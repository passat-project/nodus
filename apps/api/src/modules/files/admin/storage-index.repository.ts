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
  privacyDomains: string[];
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

  /**
   * Загружает корневые `file_objects` с агрегатами версий и производных.
   * Поддерживает keyset-пагинацию (`afterId` + `limit`) для потоковой переиндексации без OOM (#1709).
   */
  async loadRootFilesWithAggregates(
    onlyIds?: readonly string[],
    page?: { afterId?: string; limit: number; createdBefore?: Date },
  ): Promise<RootFileAggRow[]> {
    const filter = onlyIds ? Prisma.sql`AND fo.id = ANY(${onlyIds}::uuid[])` : Prisma.empty;
    const afterClause = page?.afterId
      ? Prisma.sql`AND fo.id > ${page.afterId}::uuid`
      : Prisma.empty;
    const createdBeforeClause = page?.createdBefore
      ? Prisma.sql`AND fo.created_at <= ${page.createdBefore}`
      : Prisma.empty;
    const limitClause = page ? Prisma.sql`ORDER BY fo.id ASC LIMIT ${page.limit}` : Prisma.empty;
    return this.prisma.$queryRaw<RootFileAggRow[]>(Prisma.sql`
      WITH selected_roots AS (
        SELECT fo.id, fo.owner_id, fo.name, fo.mime, fo.size
        FROM file_objects fo
        WHERE fo.derived_from IS NULL
        ${filter}
        ${afterClause}
        ${createdBeforeClause}
        ${limitClause}
      )
      SELECT
        fo.id,
        fo.owner_id AS "ownerId",
        fo.name,
        fo.mime,
        fo.size,
        COALESCE(v.cnt, 1)::int AS "versionCount",
        COALESCE(v.sum_bytes, fo.size)::bigint AS "versionsBytes",
        (COALESCE(d.sum_bytes, 0) + COALESCE(c.sum_bytes, 0))::bigint AS "derivativesBytes"
      FROM selected_roots fo
      LEFT JOIN (
        SELECT fv.file_object_id, COUNT(*)::int AS cnt, COALESCE(SUM(fv.size), 0)::bigint AS sum_bytes
        FROM file_versions fv
        INNER JOIN selected_roots sr ON sr.id = fv.file_object_id
        GROUP BY fv.file_object_id
      ) v ON v.file_object_id = fo.id
      LEFT JOIN (
        SELECT fd.file_object_id, COALESCE(SUM(fd.size), 0)::bigint AS sum_bytes
        FROM file_derivatives fd
        INNER JOIN selected_roots sr ON sr.id = fd.file_object_id
        WHERE fd.status = 'ready'
        GROUP BY fd.file_object_id
      ) d ON d.file_object_id = fo.id
      LEFT JOIN (
        SELECT ch.derived_from, COALESCE(SUM(ch.size), 0)::bigint AS sum_bytes
        FROM file_objects ch
        INNER JOIN selected_roots sr ON sr.id = ch.derived_from
        GROUP BY ch.derived_from
      ) c ON c.derived_from = fo.id
      ORDER BY fo.id ASC
    `);
  }

  /** Батчевый upsert строк `file_usage_index` одним SQL-выражением через `unnest` (#1709). */
  async upsertRows(rows: readonly FileUsageIndexUpsertRow[]): Promise<void> {
    if (rows.length === 0) return;
    const fileIds = rows.map((r) => r.fileId);
    const ownerIds = rows.map((r) => r.ownerId);
    const sources = rows.map((r) => r.source);
    const categories = rows.map((r) => r.category);
    const contextIds = rows.map((r) => r.contextId);
    const contextLabels = rows.map((r) => r.contextLabel);
    const lockeds = rows.map((r) => r.locked);
    const confidentials = rows.map((r) => r.confidential);
    // Передаём `privacy_domains` через JSON-массив, т.к. PostgreSQL `unnest` разворачивает 2D-массив в скаляры.
    const privacyDomainsJson = rows.map((r) => JSON.stringify(r.privacyDomains));
    const versionsBytes = rows.map((r) => r.versionsBytes);
    const derivativesBytes = rows.map((r) => r.derivativesBytes);
    const totalBytes = rows.map((r) => r.totalBytes);
    const versionCounts = rows.map((r) => r.versionCount);
    const indexedAts = rows.map((r) => r.indexedAt);

    await this.prisma.$executeRaw(Prisma.sql`
      INSERT INTO file_usage_index (
        file_id, owner_id, source, category, context_id, context_label,
        locked, confidential, privacy_domains,
        versions_bytes, derivatives_bytes, total_bytes, version_count, indexed_at
      )
      SELECT
        t.file_id,
        t.owner_id,
        t.source,
        t.category,
        t.context_id,
        t.context_label,
        t.locked,
        t.confidential,
        ARRAY(SELECT jsonb_array_elements_text(t.privacy_domains_json)),
        t.versions_bytes,
        t.derivatives_bytes,
        t.total_bytes,
        t.version_count,
        t.indexed_at
      FROM unnest(
        ${fileIds}::uuid[],
        ${ownerIds}::uuid[],
        ${sources}::text[],
        ${categories}::text[],
        ${contextIds}::uuid[],
        ${contextLabels}::text[],
        ${lockeds}::boolean[],
        ${confidentials}::boolean[],
        ${privacyDomainsJson}::jsonb[],
        ${versionsBytes}::bigint[],
        ${derivativesBytes}::bigint[],
        ${totalBytes}::bigint[],
        ${versionCounts}::int[],
        ${indexedAts}::timestamptz[]
      ) AS t(
        file_id, owner_id, source, category, context_id, context_label,
        locked, confidential, privacy_domains_json,
        versions_bytes, derivatives_bytes, total_bytes, version_count, indexed_at
      )
      INNER JOIN file_objects fo ON fo.id = t.file_id AND fo.derived_from IS NULL
      ORDER BY t.file_id ASC
      ON CONFLICT (file_id) DO UPDATE SET
        owner_id = EXCLUDED.owner_id,
        source = EXCLUDED.source,
        category = EXCLUDED.category,
        context_id = EXCLUDED.context_id,
        context_label = EXCLUDED.context_label,
        locked = EXCLUDED.locked,
        confidential = EXCLUDED.confidential,
        privacy_domains = EXCLUDED.privacy_domains,
        versions_bytes = EXCLUDED.versions_bytes,
        derivatives_bytes = EXCLUDED.derivatives_bytes,
        total_bytes = EXCLUDED.total_bytes,
        version_count = EXCLUDED.version_count,
        indexed_at = EXCLUDED.indexed_at
      WHERE file_usage_index.indexed_at <= EXCLUDED.indexed_at
    `);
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
