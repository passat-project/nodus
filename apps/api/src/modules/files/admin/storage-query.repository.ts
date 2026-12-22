import { Inject, Injectable } from '@nestjs/common';
import type {
  StorageFileCategory,
  StorageFileRow,
  StorageFilesQuery,
  StorageFileUsagesResponse,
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
import { extractFileExtension } from './storage-category.util.js';
import { expandGroupFileIdsQuery, listFileUsagesQuery } from './storage-group-query.repository.js';
import {
  fallbackStorageOwner,
  fileOrderSql,
  loadStorageOwners,
  parseSafeStorageCursor,
} from './storage-owners.util.js';
import { sqlUsageVisible, type StorageVisibilityScope } from './storage-privacy.util.js';
import { listTrashQuery } from './storage-trash-query.repository.js';

/**
 * Репозиторий сгруппированных табличных выборок реестра файлов и 30-дневной корзины (#1238, #1504):
 * одна строка = один физический файл на диске (`COALESCE(blob_id, id)`).
 * Конструктивная приватность: ни один метод не формирует URL содержимого, а без права
 * `correspondence.view_confidential` конфиденциальные письма скрываются в SQL (fail-closed).
 */
@Injectable()
export class StorageQueryRepository {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(USER_PROFILE_READER) private readonly userProfiles: UserProfileReader,
  ) {}

  /** Реестр активных физических файлов (1 строка = 1 файл в SILO; fail-closed по доменам приватности). */
  async listFiles(
    query: StorageFilesQuery,
    scopeOrFlag: StorageVisibilityScope | boolean,
  ): Promise<{
    items: StorageFileRow[];
    nextCursor: string | null;
    totalCount: number;
    totalBytes: number;
  }> {
    const baseConditions: Prisma.Sql[] = [
      Prisma.sql`fo.deleted_at IS NULL`,
      Prisma.sql`fo.derived_from IS NULL`,
      sqlUsageVisible('fui', scopeOrFlag),
    ];

    const matchConditions: Prisma.Sql[] = [...baseConditions];
    if (query.ownerId) {
      matchConditions.push(Prisma.sql`fui.owner_id = ${query.ownerId}::uuid`);
    }
    if (query.source) {
      matchConditions.push(Prisma.sql`fui.source = ${query.source}`);
    }
    if (query.category) {
      matchConditions.push(Prisma.sql`fui.category = ${query.category}`);
    }
    if (query.q && query.q.trim().length > 0) {
      const pattern = `%${escapeLikePattern(query.q.trim())}%`;
      const matchedUsers = await this.userProfiles.searchByDisplayName(query.q.trim(), 50);
      const matchedIds = matchedUsers.map((u) => u.id);
      if (matchedIds.length > 0) {
        matchConditions.push(Prisma.sql`(
          fo.name ILIKE ${pattern} ESCAPE '\\'
          OR COALESCE(fui.context_label, '') ILIKE ${pattern} ESCAPE '\\'
          OR fui.owner_id = ANY(${matchedIds}::uuid[])
        )`);
      } else {
        matchConditions.push(Prisma.sql`(
          fo.name ILIKE ${pattern} ESCAPE '\\'
          OR COALESCE(fui.context_label, '') ILIKE ${pattern} ESCAPE '\\'
        )`);
      }
    }

    const groupConditions: Prisma.Sql[] = [Prisma.sql`TRUE`];
    if (query.minBytes !== undefined && query.minBytes > 0) {
      groupConditions.push(Prisma.sql`g."totalBytes" >= ${BigInt(query.minBytes)}`);
    }
    if (query.olderDays !== undefined && query.olderDays > 0) {
      groupConditions.push(
        Prisma.sql`g."createdAt" <= NOW() - make_interval(days => ${query.olderDays})`,
      );
    }

    const baseWhere = Prisma.join(baseConditions, ' AND ');
    const matchWhere = Prisma.join(matchConditions, ' AND ');
    const groupWhere = Prisma.join(groupConditions, ' AND ');
    const orderBy = fileOrderSql(query.sort);
    const offset = parseSafeStorageCursor(query.cursor);

    const groupedCte = Prisma.sql`
      WITH matched_keys AS (
        SELECT DISTINCT COALESCE(fo.blob_id::text, fo.id::text) AS gkey
        FROM file_usage_index fui
        INNER JOIN file_objects fo ON fo.id = fui.file_id
        WHERE ${matchWhere}
      ),
      grouped AS (
        SELECT
          (ARRAY_AGG(fo.id ORDER BY fo.created_at ASC, fo.id ASC))[1] AS id,
          (ARRAY_AGG(fo.name ORDER BY fo.created_at ASC, fo.id ASC))[1] AS name,
          (ARRAY_AGG(fo.mime ORDER BY fo.created_at ASC, fo.id ASC))[1] AS mime,
          MAX(fo.size)::int AS size,
          MIN(fo.created_at) AS "createdAt",
          (ARRAY_AGG(fui.owner_id ORDER BY fo.created_at ASC, fo.id ASC))[1] AS "ownerId",
          ARRAY_AGG(DISTINCT fui.owner_id ORDER BY fui.owner_id) AS "ownerIds",
          (ARRAY_AGG(fui.source ORDER BY fo.created_at ASC, fo.id ASC))[1] AS source,
          ARRAY_AGG(DISTINCT fui.source ORDER BY fui.source) AS sources,
          (ARRAY_AGG(fui.category ORDER BY fo.created_at ASC, fo.id ASC))[1] AS category,
          CASE WHEN COUNT(*) = 1 THEN MAX(fui.context_label) ELSE NULL END AS "contextLabel",
          BOOL_OR(fui.locked) AS locked,
          MAX(fui.versions_bytes)::bigint AS "versionsBytes",
          MAX(fui.derivatives_bytes)::bigint AS "derivativesBytes",
          MAX(fui.total_bytes)::bigint AS "totalBytes",
          MAX(fui.version_count)::int AS "versionCount",
          COUNT(*)::int AS "copyCount"
        FROM file_usage_index fui
        INNER JOIN file_objects fo ON fo.id = fui.file_id
        INNER JOIN matched_keys mk ON mk.gkey = COALESCE(fo.blob_id::text, fo.id::text)
        WHERE ${baseWhere}
        GROUP BY COALESCE(fo.blob_id::text, fo.id::text)
      )
    `;

    const [totals, rows] = await Promise.all([
      this.prisma.$queryRaw<Array<{ cnt: bigint; sumBytes: bigint }>>(Prisma.sql`
        ${groupedCte}
        SELECT COUNT(*)::bigint AS cnt, COALESCE(SUM(g."totalBytes"), 0)::bigint AS "sumBytes"
        FROM grouped g
        WHERE ${groupWhere}
      `),
      this.prisma.$queryRaw<
        Array<{
          id: string;
          name: string;
          mime: string;
          size: number;
          createdAt: Date;
          ownerId: string;
          ownerIds: string[];
          source: string;
          sources: string[];
          category: string;
          contextLabel: string | null;
          locked: boolean;
          versionsBytes: bigint;
          derivativesBytes: bigint;
          totalBytes: bigint;
          versionCount: number;
          copyCount: number;
        }>
      >(Prisma.sql`
        ${groupedCte}
        SELECT g.*
        FROM grouped g
        WHERE ${groupWhere}
        ORDER BY ${orderBy}
        LIMIT ${query.limit} OFFSET ${offset}
      `),
    ]);

    const allOwnerIds = rows.flatMap((r) => [r.ownerId, ...(r.ownerIds ?? [])]);
    const owners = await loadStorageOwners(this.userProfiles, allOwnerIds);
    const totalCount = Number(totals[0]?.cnt ?? 0);
    const totalBytes = Number(totals[0]?.sumBytes ?? 0);
    const nextCursor = offset + rows.length < totalCount ? String(offset + rows.length) : null;

    const items: StorageFileRow[] = rows.map((r) => {
      const uniqueOwnerIds = r.ownerIds?.length ? r.ownerIds : [r.ownerId];
      const uniqueSources = (r.sources?.length ? r.sources : [r.source]) as StorageSource[];
      return {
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
        sources: uniqueSources,
        contextLabel: r.contextLabel,
        owner: owners.get(r.ownerId) ?? fallbackStorageOwner(r.ownerId),
        owners: uniqueOwnerIds.map((uid) => owners.get(uid) ?? fallbackStorageOwner(uid)),
        createdAt: r.createdAt.toISOString(),
        locked: r.locked,
        copyCount: Math.max(1, Number(r.copyCount ?? 1)),
      };
    });

    return { items, nextCursor, totalCount, totalBytes };
  }

  /** Реестр файлов в единой 30-дневной корзине (1 строка = 1 физический файл в корзине). */
  listTrash(
    query: StorageTrashQuery,
    scopeOrFlag: StorageVisibilityScope | boolean,
  ): Promise<{
    items: StorageTrashRow[];
    nextCursor: string | null;
    totalCount: number;
    totalBytes: number;
  }> {
    return listTrashQuery(this.prisma, this.userProfiles, query, scopeOrFlag);
  }

  /** Список всех видимых активных привязок физического файла для окна «Сведения о файле». */
  listFileUsages(
    fileId: string,
    scopeOrFlag: StorageVisibilityScope | boolean,
  ): Promise<StorageFileUsagesResponse> {
    return listFileUsagesQuery(this.prisma, this.userProfiles, fileId, scopeOrFlag);
  }

  /** Расширяет ID до всех видимых привязок тех же физических файлов (для удаления/восстановления группой). */
  expandGroupFileIds(
    fileIds: readonly string[],
    onlyTrashed: boolean,
    scopeOrFlag: StorageVisibilityScope | boolean,
  ): Promise<string[]> {
    return expandGroupFileIdsQuery(this.prisma, fileIds, onlyTrashed, scopeOrFlag);
  }
}
