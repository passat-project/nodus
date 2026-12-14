import { Inject, Injectable } from '@nestjs/common';
import type {
  StorageDeleteReason,
  StorageFileCategory,
  StorageFileRow,
  StorageFilesQuery,
  StorageSource,
  StorageTrashQuery,
  StorageTrashRow,
} from '@nodus/contracts';

import { escapeLikePattern } from '../../../core/database/like-pattern.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { STORAGE_TRASH_RETENTION_DAYS } from '../storage/files-trash.repository.js';
import { classifyFileCategory, extractFileExtension } from './storage-category.util.js';
import {
  fallbackStorageOwner,
  loadStorageOwners,
  parseSafeStorageCursor,
} from './storage-owners.util.js';

const DAY_MS = 86_400_000;

/**
 * Репозиторий табличных выборок реестра файлов и 30-дневной корзины (#1238).
 * Конструктивная приватность: ни один метод не формирует URL содержимого файлов,
 * а без права `correspondence.view_confidential` конфиденциальные письма скрываются в SQL.
 */
@Injectable()
export class StorageQueryRepository {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(USER_PROFILE_READER) private readonly userProfiles: UserProfileReader,
  ) {}

  /** Реестр активных файлов (только метаданные, без URL; скрывает `confidential` без права). */
  async listFiles(
    query: StorageFilesQuery,
    canViewConfidential: boolean,
  ): Promise<{
    items: StorageFileRow[];
    nextCursor: string | null;
    totalCount: number;
    totalBytes: number;
  }> {
    const conditions: Prisma.Sql[] = [Prisma.sql`fo.deleted_at IS NULL`];
    if (!canViewConfidential) {
      conditions.push(Prisma.sql`NOT fui.confidential`);
    }
    if (query.ownerId) {
      conditions.push(Prisma.sql`fui.owner_id = ${query.ownerId}::uuid`);
    }
    if (query.source) {
      conditions.push(Prisma.sql`fui.source = ${query.source}`);
    }
    if (query.category) {
      conditions.push(Prisma.sql`fui.category = ${query.category}`);
    }
    if (query.minBytes !== undefined && query.minBytes > 0) {
      conditions.push(Prisma.sql`fui.total_bytes >= ${BigInt(query.minBytes)}`);
    }
    if (query.olderDays !== undefined && query.olderDays > 0) {
      conditions.push(
        Prisma.sql`fo.created_at <= NOW() - make_interval(days => ${query.olderDays})`,
      );
    }
    const dupConfJoin = canViewConfidential
      ? Prisma.empty
      : Prisma.sql`INNER JOIN file_usage_index fui2 ON fui2.file_id = fo2.id AND NOT fui2.confidential`;
    if (query.duplicatesOnly) {
      // CAS-файлы сверяются точно по `blob_id` (с `dupConfJoin` — 0 оракула конфиденциальных писем);
      // legacy-файлы (`blob_id IS NULL`) используют прежний эвристический fallback по имени и размеру.
      conditions.push(Prisma.sql`
        EXISTS (
          SELECT 1 FROM file_objects fo2
          ${dupConfJoin}
          WHERE fo2.id <> fo.id
            AND fo2.deleted_at IS NULL
            AND fo2.derived_from IS NULL
            AND (
              (fo.blob_id IS NOT NULL AND fo2.blob_id = fo.blob_id)
              OR (fo.blob_id IS NULL AND fo2.blob_id IS NULL AND fo2.size = fo.size AND lower(fo2.name) = lower(fo.name))
            )
        )
      `);
    }
    if (query.q && query.q.trim().length > 0) {
      const pattern = `%${escapeLikePattern(query.q.trim())}%`;
      const matchedUsers = await this.userProfiles.searchByDisplayName(query.q.trim(), 50);
      const matchedIds = matchedUsers.map((u) => u.id);
      if (matchedIds.length > 0) {
        conditions.push(Prisma.sql`(
          fo.name ILIKE ${pattern} ESCAPE '\\'
          OR COALESCE(fui.context_label, '') ILIKE ${pattern} ESCAPE '\\'
          OR fui.owner_id = ANY(${matchedIds}::uuid[])
        )`);
      } else {
        conditions.push(Prisma.sql`(
          fo.name ILIKE ${pattern} ESCAPE '\\'
          OR COALESCE(fui.context_label, '') ILIKE ${pattern} ESCAPE '\\'
        )`);
      }
    }

    const where = Prisma.join(conditions, ' AND ');
    const orderBy = fileOrderSql(query.sort);
    const offset = parseSafeStorageCursor(query.cursor);

    const [totals, rows] = await Promise.all([
      this.prisma.$queryRaw<Array<{ cnt: bigint; sumBytes: bigint }>>(Prisma.sql`
        SELECT COUNT(*)::bigint AS cnt, COALESCE(SUM(fui.total_bytes), 0)::bigint AS "sumBytes"
        FROM file_usage_index fui
        INNER JOIN file_objects fo ON fo.id = fui.file_id
        WHERE ${where}
      `),
      this.prisma.$queryRaw<
        Array<{
          id: string;
          name: string;
          mime: string;
          size: number;
          createdAt: Date;
          ownerId: string;
          source: string;
          category: string;
          contextLabel: string | null;
          locked: boolean;
          versionsBytes: bigint;
          derivativesBytes: bigint;
          totalBytes: bigint;
          versionCount: number;
          isDup: boolean;
          sharedCopiesCount: number;
        }>
      >(Prisma.sql`
        SELECT
          fo.id, fo.name, fo.mime, fo.size, fo.created_at AS "createdAt",
          fui.owner_id AS "ownerId", fui.source, fui.category,
          fui.context_label AS "contextLabel", fui.locked,
          fui.versions_bytes AS "versionsBytes",
          fui.derivatives_bytes AS "derivativesBytes",
          fui.total_bytes AS "totalBytes",
          fui.version_count AS "versionCount",
          EXISTS (
            SELECT 1 FROM file_objects fo2
            ${dupConfJoin}
            WHERE fo2.id <> fo.id AND fo2.deleted_at IS NULL AND fo2.derived_from IS NULL
              AND (
                (fo.blob_id IS NOT NULL AND fo2.blob_id = fo.blob_id)
                OR (fo.blob_id IS NULL AND fo2.blob_id IS NULL AND fo2.size = fo.size AND lower(fo2.name) = lower(fo.name))
              )
          ) AS "isDup",
          CASE
            WHEN fo.blob_id IS NULL THEN 1
            ELSE GREATEST(
              1,
              (
                SELECT COUNT(*)::int FROM file_objects fo2
                ${dupConfJoin}
                WHERE fo2.blob_id = fo.blob_id
                  AND fo2.deleted_at IS NULL
                  AND fo2.derived_from IS NULL
              )
            )
          END AS "sharedCopiesCount"
        FROM file_usage_index fui
        INNER JOIN file_objects fo ON fo.id = fui.file_id
        WHERE ${where}
        ORDER BY ${orderBy}
        LIMIT ${query.limit} OFFSET ${offset}
      `),
    ]);

    const owners = await loadStorageOwners(
      this.userProfiles,
      rows.map((r) => r.ownerId),
    );
    const totalCount = Number(totals[0]?.cnt ?? 0);
    const totalBytes = Number(totals[0]?.sumBytes ?? 0);
    const nextCursor = offset + rows.length < totalCount ? String(offset + rows.length) : null;

    const items: StorageFileRow[] = rows.map((r) => ({
      id: r.id,
      name: r.name,
      extension: extractFileExtension(r.name),
      mime: r.mime,
      category: r.category as StorageFileCategory,
      size: r.size,
      versionsBytes: Number(r.versionsBytes),
      derivativesBytes: Number(r.derivativesBytes),
      totalBytes: Number(r.totalBytes),
      versionCount: r.versionCount,
      source: r.source as StorageSource,
      contextLabel: r.contextLabel,
      owner: owners.get(r.ownerId) ?? fallbackStorageOwner(r.ownerId),
      createdAt: r.createdAt.toISOString(),
      locked: r.locked,
      isDuplicateCandidate: r.isDup,
      sharedCopiesCount: Math.max(1, Number(r.sharedCopiesCount ?? 1)),
    }));

    return { items, nextCursor, totalCount, totalBytes };
  }

  /** Реестр файлов в единой 30-дневной корзине. */
  async listTrash(
    query: StorageTrashQuery,
    canViewConfidential: boolean,
  ): Promise<{
    items: StorageTrashRow[];
    nextCursor: string | null;
    totalCount: number;
    totalBytes: number;
  }> {
    const conditions: Prisma.Sql[] = [
      Prisma.sql`fo.deleted_at IS NOT NULL`,
      Prisma.sql`fo.derived_from IS NULL`,
    ];
    if (!canViewConfidential) {
      // Fail-closed: неиндексированный файл не раскрывается без права (предварительно доиндексируется).
      conditions.push(Prisma.sql`fui.file_id IS NOT NULL AND NOT fui.confidential`);
    }
    if (query.reason) {
      conditions.push(Prisma.sql`fo.deleted_reason = ${query.reason}`);
    }
    if (query.q && query.q.trim().length > 0) {
      const pattern = `%${escapeLikePattern(query.q.trim())}%`;
      conditions.push(Prisma.sql`fo.name ILIKE ${pattern} ESCAPE '\\'`);
    }

    const where = Prisma.join(conditions, ' AND ');
    const orderBy = trashOrderSql(query.sort);
    const offset = parseSafeStorageCursor(query.cursor);

    const [totals, rows] = await Promise.all([
      this.prisma.$queryRaw<Array<{ cnt: bigint; sumBytes: bigint }>>(Prisma.sql`
        SELECT
          COUNT(*)::bigint AS cnt,
          COALESCE(SUM(COALESCE(fui.total_bytes, fo.size)), 0)::bigint AS "sumBytes"
        FROM file_objects fo
        LEFT JOIN file_usage_index fui ON fui.file_id = fo.id
        WHERE ${where}
      `),
      this.prisma.$queryRaw<
        Array<{
          id: string;
          name: string;
          mime: string;
          size: number;
          ownerId: string;
          deletedAt: Date;
          deletedBy: string | null;
          deletedReason: string | null;
          source: string | null;
          category: string | null;
          contextLabel: string | null;
          totalBytes: bigint | null;
        }>
      >(Prisma.sql`
        SELECT
          fo.id, fo.name, fo.mime, fo.size, fo.owner_id AS "ownerId",
          fo.deleted_at AS "deletedAt", fo.deleted_by AS "deletedBy",
          fo.deleted_reason AS "deletedReason",
          fui.source, fui.category, fui.context_label AS "contextLabel",
          fui.total_bytes AS "totalBytes"
        FROM file_objects fo
        LEFT JOIN file_usage_index fui ON fui.file_id = fo.id
        WHERE ${where}
        ORDER BY ${orderBy}
        LIMIT ${query.limit} OFFSET ${offset}
      `),
    ]);

    const userIds = [
      ...rows.map((r) => r.ownerId),
      ...rows.map((r) => r.deletedBy).filter((id): id is string => id !== null),
    ];
    const owners = await loadStorageOwners(this.userProfiles, userIds);
    const totalCount = Number(totals[0]?.cnt ?? 0);
    const totalBytes = Number(totals[0]?.sumBytes ?? 0);
    const nextCursor = offset + rows.length < totalCount ? String(offset + rows.length) : null;
    const nowMs = Date.now();

    const items: StorageTrashRow[] = rows.map((r) => {
      const expiresMs = r.deletedAt.getTime() + STORAGE_TRASH_RETENTION_DAYS * DAY_MS;
      const daysLeft = Math.max(0, Math.ceil((expiresMs - nowMs) / DAY_MS));
      const reason = (r.deletedReason ?? 'admin_cleanup') as StorageDeleteReason;
      return {
        id: r.id,
        name: r.name,
        extension: extractFileExtension(r.name),
        mime: r.mime,
        category: (r.category ?? classifyFileCategory(r.name, r.mime)) as StorageFileCategory,
        size: r.size,
        totalBytes: Number(r.totalBytes ?? r.size),
        source: (r.source ?? 'orphan') as StorageSource,
        contextLabel: r.contextLabel,
        owner: owners.get(r.ownerId) ?? fallbackStorageOwner(r.ownerId),
        deletedAt: r.deletedAt.toISOString(),
        deletedByName: r.deletedBy ? (owners.get(r.deletedBy)?.displayName ?? null) : null,
        deletedReason: reason,
        expiresAt: new Date(expiresMs).toISOString(),
        daysLeft,
      };
    });

    return { items, nextCursor, totalCount, totalBytes };
  }
}

function fileOrderSql(sort: StorageFilesQuery['sort']): Prisma.Sql {
  switch (sort) {
    case 'totalBytes:asc':
      return Prisma.sql`fui.total_bytes ASC, fo.id ASC`;
    case 'createdAt:desc':
      return Prisma.sql`fo.created_at DESC, fo.id ASC`;
    case 'createdAt:asc':
      return Prisma.sql`fo.created_at ASC, fo.id ASC`;
    case 'name:asc':
      return Prisma.sql`lower(fo.name) ASC, fo.id ASC`;
    case 'name:desc':
      return Prisma.sql`lower(fo.name) DESC, fo.id ASC`;
    case 'totalBytes:desc':
    default:
      return Prisma.sql`fui.total_bytes DESC, fo.id ASC`;
  }
}

function trashOrderSql(sort: StorageTrashQuery['sort']): Prisma.Sql {
  switch (sort) {
    case 'deletedAt:asc':
      return Prisma.sql`fo.deleted_at ASC, fo.id ASC`;
    case 'totalBytes:desc':
      return Prisma.sql`COALESCE(fui.total_bytes, fo.size) DESC, fo.id ASC`;
    case 'deletedAt:desc':
    default:
      return Prisma.sql`fo.deleted_at DESC, fo.id ASC`;
  }
}
