import { Inject, Injectable } from '@nestjs/common';
import type {
  StorageCategoryBucket,
  StorageFileCategory,
  StorageMonthlyPoint,
  StorageSource,
  StorageSourceBucket,
  StorageTopUser,
  StorageUserRow,
  StorageUsersQuery,
} from '@nodus/contracts';

import { PrismaService } from '../../../core/database/prisma.service.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { loadStorageOwners, parseSafeStorageCursor } from './storage-owners.util.js';

/**
 * Аналитический репозиторий сводки `/overview` и среза «По сотрудникам» (#1238).
 * Выделен из `StorageQueryRepository` по I5 (≤ 300 строк).
 */
@Injectable()
export class StorageOverviewRepository {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(USER_PROFILE_READER) private readonly userProfiles: UserProfileReader,
  ) {}

  /** Агрегаты для верхней панели `/overview` (SILO, источники, категории, рост 6 мес, топ-6). */
  async readOverviewAggregates(): Promise<{
    activeCount: number;
    activeBytes: number;
    versionsBytes: number;
    derivativesBytes: number;
    trashCount: number;
    trashBytes: number;
    bySource: StorageSourceBucket[];
    byCategory: StorageCategoryBucket[];
    monthlyGrowth: StorageMonthlyPoint[];
    topUsers: StorageTopUser[];
    indexedAt: string | null;
  }> {
    const [activeAgg, trashAgg, sourceRows, catRows, monthRows, topRows, lastIdx] =
      await Promise.all([
        this.prisma.$queryRaw<
          Array<{
            cnt: bigint;
            activeBytes: bigint;
            versionsBytes: bigint;
            derivativesBytes: bigint;
          }>
        >(Prisma.sql`
          SELECT
            COUNT(*)::bigint AS cnt,
            COALESCE(SUM(fo.size), 0)::bigint AS "activeBytes",
            COALESCE(SUM(fui.versions_bytes), 0)::bigint AS "versionsBytes",
            COALESCE(SUM(fui.derivatives_bytes), 0)::bigint AS "derivativesBytes"
          FROM file_objects fo
          LEFT JOIN file_usage_index fui ON fui.file_id = fo.id
          WHERE fo.deleted_at IS NULL AND fo.derived_from IS NULL
        `),
        this.prisma.$queryRaw<Array<{ cnt: bigint; bytes: bigint }>>(Prisma.sql`
          SELECT
            COUNT(*)::bigint AS cnt,
            COALESCE(SUM(COALESCE(fui.total_bytes, fo.size)), 0)::bigint AS bytes
          FROM file_objects fo
          LEFT JOIN file_usage_index fui ON fui.file_id = fo.id
          WHERE fo.deleted_at IS NOT NULL AND fo.derived_from IS NULL
        `),
        this.prisma.$queryRaw<Array<{ source: string; bytes: bigint; cnt: bigint }>>(Prisma.sql`
          SELECT fui.source, COALESCE(SUM(fui.total_bytes), 0)::bigint AS bytes, COUNT(*)::bigint AS cnt
          FROM file_usage_index fui
          INNER JOIN file_objects fo ON fo.id = fui.file_id
          WHERE fo.deleted_at IS NULL
          GROUP BY fui.source
          ORDER BY bytes DESC
        `),
        this.prisma.$queryRaw<Array<{ category: string; bytes: bigint; cnt: bigint }>>(Prisma.sql`
          SELECT fui.category, COALESCE(SUM(fui.total_bytes), 0)::bigint AS bytes, COUNT(*)::bigint AS cnt
          FROM file_usage_index fui
          INNER JOIN file_objects fo ON fo.id = fui.file_id
          WHERE fo.deleted_at IS NULL
          GROUP BY fui.category
          ORDER BY bytes DESC
        `),
        this.prisma.$queryRaw<Array<{ month: string; addedBytes: bigint; cnt: bigint }>>(Prisma.sql`
          SELECT
            to_char(date_trunc('month', fo.created_at), 'YYYY-MM') AS month,
            COALESCE(SUM(COALESCE(fui.total_bytes, fo.size)), 0)::bigint AS "addedBytes",
            COUNT(*)::bigint AS cnt
          FROM file_objects fo
          LEFT JOIN file_usage_index fui ON fui.file_id = fo.id
          WHERE fo.derived_from IS NULL
            AND fo.created_at >= date_trunc('month', NOW()) - INTERVAL '5 months'
          GROUP BY 1
          ORDER BY 1 ASC
        `),
        this.prisma.$queryRaw<
          Array<{ ownerId: string; totalBytes: bigint; directBytes: bigint; cnt: bigint }>
        >(Prisma.sql`
          SELECT
            fui.owner_id AS "ownerId",
            COALESCE(SUM(fui.total_bytes), 0)::bigint AS "totalBytes",
            COALESCE(SUM(CASE WHEN fui.source = 'direct_chat' THEN fui.total_bytes ELSE 0 END), 0)::bigint AS "directBytes",
            COUNT(*)::bigint AS cnt
          FROM file_usage_index fui
          INNER JOIN file_objects fo ON fo.id = fui.file_id
          WHERE fo.deleted_at IS NULL
          GROUP BY fui.owner_id
          ORDER BY "totalBytes" DESC
          LIMIT 6
        `),
        this.prisma.fileUsageIndex.aggregate({ _max: { indexedAt: true } }),
      ]);

    const owners = await loadStorageOwners(
      this.userProfiles,
      topRows.map((r) => r.ownerId),
    );

    let running = 0;
    const monthlyGrowth: StorageMonthlyPoint[] = monthRows.map((m) => {
      const added = Number(m.addedBytes);
      running += added;
      return {
        month: m.month,
        addedBytes: added,
        cumulativeBytes: running,
        filesCount: Number(m.cnt),
      };
    });

    return {
      activeCount: Number(activeAgg[0]?.cnt ?? 0),
      activeBytes: Number(activeAgg[0]?.activeBytes ?? 0),
      versionsBytes: Number(activeAgg[0]?.versionsBytes ?? 0),
      derivativesBytes: Number(activeAgg[0]?.derivativesBytes ?? 0),
      trashCount: Number(trashAgg[0]?.cnt ?? 0),
      trashBytes: Number(trashAgg[0]?.bytes ?? 0),
      bySource: sourceRows.map((r) => ({
        source: r.source as StorageSource,
        bytes: Number(r.bytes),
        count: Number(r.cnt),
      })),
      byCategory: catRows.map((r) => ({
        category: r.category as StorageFileCategory,
        bytes: Number(r.bytes),
        count: Number(r.cnt),
      })),
      monthlyGrowth,
      topUsers: topRows.map((r) => {
        const ref = owners.get(r.ownerId);
        return {
          userId: r.ownerId,
          displayName: ref?.displayName ?? 'Сотрудник',
          departmentName: ref?.departmentName ?? null,
          avatarUrl: ref?.avatarUrl ?? null,
          totalBytes: Number(r.totalBytes),
          directBytes: Number(r.directBytes),
          filesCount: Number(r.cnt),
        };
      }),
      indexedAt: lastIdx._max.indexedAt?.toISOString() ?? null,
    };
  }

  /** Срез «По сотрудникам» с разбивкой на личные чаты, рабочие чаты и письма/БЗ (скрывает confidential без права). */
  async listUsers(
    query: StorageUsersQuery,
    canViewConfidential = false,
  ): Promise<{
    items: StorageUserRow[];
    nextCursor: string | null;
    totalCount: number;
  }> {
    const confClause = canViewConfidential ? Prisma.empty : Prisma.sql`AND NOT fui.confidential`;
    const rawRows = await this.prisma.$queryRaw<
      Array<{
        ownerId: string;
        filesCount: bigint;
        totalBytes: bigint;
        directBytes: bigint;
        workChatsBytes: bigint;
        docsBytes: bigint;
        largestFileBytes: bigint;
        largestFileName: string | null;
        lastUploadAt: Date | null;
      }>
    >(Prisma.sql`
      SELECT
        fui.owner_id AS "ownerId",
        COUNT(*)::bigint AS "filesCount",
        COALESCE(SUM(fui.total_bytes), 0)::bigint AS "totalBytes",
        COALESCE(SUM(CASE WHEN fui.source = 'direct_chat' THEN fui.total_bytes ELSE 0 END), 0)::bigint AS "directBytes",
        COALESCE(SUM(CASE WHEN fui.source IN ('group_chat','task','project') THEN fui.total_bytes ELSE 0 END), 0)::bigint AS "workChatsBytes",
        COALESCE(SUM(CASE WHEN fui.source IN ('letter','letter_chat','kb') THEN fui.total_bytes ELSE 0 END), 0)::bigint AS "docsBytes",
        COALESCE(MAX(fui.total_bytes), 0)::bigint AS "largestFileBytes",
        (ARRAY_AGG(fo.name ORDER BY fui.total_bytes DESC))[1] AS "largestFileName",
        MAX(fo.created_at) AS "lastUploadAt"
      FROM file_usage_index fui
      INNER JOIN file_objects fo ON fo.id = fui.file_id
      WHERE fo.deleted_at IS NULL ${confClause}
      GROUP BY fui.owner_id
    `);

    const totalAll = rawRows.reduce((s, r) => s + Number(r.totalBytes), 0) || 1;
    const owners = await loadStorageOwners(
      this.userProfiles,
      rawRows.map((r) => r.ownerId),
    );
    const q = query.q?.trim().toLowerCase() ?? '';

    let rows: StorageUserRow[] = rawRows.map((r) => {
      const owner = owners.get(r.ownerId);
      const totalBytes = Number(r.totalBytes);
      return {
        userId: r.ownerId,
        displayName: owner?.displayName ?? 'Сотрудник',
        departmentName: owner?.departmentName ?? null,
        avatarUrl: owner?.avatarUrl ?? null,
        filesCount: Number(r.filesCount),
        totalBytes,
        sharePercent: Number(((totalBytes / totalAll) * 100).toFixed(1)),
        directBytes: Number(r.directBytes),
        workChatsBytes: Number(r.workChatsBytes),
        docsBytes: Number(r.docsBytes),
        largestFileBytes: Number(r.largestFileBytes),
        largestFileName: r.largestFileName,
        lastUploadAt: r.lastUploadAt?.toISOString() ?? null,
      };
    });

    if (query.directOnly) rows = rows.filter((r) => r.directBytes > 0);
    if (q) {
      rows = rows.filter(
        (r) =>
          r.displayName.toLowerCase().includes(q) ||
          (r.departmentName ?? '').toLowerCase().includes(q),
      );
    }

    const [field, dir] = query.sort.split(':') as [string, 'asc' | 'desc'];
    const sign = dir === 'asc' ? 1 : -1;
    rows.sort((a, b) => {
      if (field === 'displayName') return a.displayName.localeCompare(b.displayName, 'ru') * sign;
      if (field === 'lastUploadAt') {
        const at = a.lastUploadAt ? Date.parse(a.lastUploadAt) : 0;
        const bt = b.lastUploadAt ? Date.parse(b.lastUploadAt) : 0;
        return (at - bt) * sign;
      }
      const av = Number((a as Record<string, unknown>)[field] ?? 0);
      const bv = Number((b as Record<string, unknown>)[field] ?? 0);
      return (av - bv) * sign;
    });

    const offset = parseSafeStorageCursor(query.cursor);
    const page = rows.slice(offset, offset + query.limit);
    const nextCursor = offset + page.length < rows.length ? String(offset + page.length) : null;
    return { items: page, nextCursor, totalCount: rows.length };
  }

  /** Точечный расчёт объёма одного сотрудника (для `notifyUser`, работает за пределами топ-100). */
  async readUserTotals(userId: string): Promise<{ totalBytes: number; directBytes: number }> {
    const rows = await this.prisma.$queryRaw<Array<{ totalBytes: bigint; directBytes: bigint }>>(
      Prisma.sql`
        SELECT
          COALESCE(SUM(fui.total_bytes), 0)::bigint AS "totalBytes",
          COALESCE(SUM(CASE WHEN fui.source = 'direct_chat' THEN fui.total_bytes ELSE 0 END), 0)::bigint AS "directBytes"
        FROM file_usage_index fui
        INNER JOIN file_objects fo ON fo.id = fui.file_id
        WHERE fui.owner_id = ${userId}::uuid AND fo.deleted_at IS NULL
      `,
    );
    return {
      totalBytes: Number(rows[0]?.totalBytes ?? 0),
      directBytes: Number(rows[0]?.directBytes ?? 0),
    };
  }

  /** Суммарный вес указанного набора `fileIds` (для счётчиков раздела «Уборка»). */
  async sumBytesByFileIds(fileIds: readonly string[]): Promise<{ count: number; bytes: number }> {
    if (fileIds.length === 0) return { count: 0, bytes: 0 };
    const unique = [...new Set(fileIds)];
    const rows = await this.prisma.$queryRaw<Array<{ cnt: bigint; bytes: bigint }>>(Prisma.sql`
      SELECT COUNT(*)::bigint AS cnt, COALESCE(SUM(size), 0)::bigint AS bytes
      FROM file_objects
      WHERE id = ANY(${unique}::uuid[]) AND deleted_at IS NULL
    `);
    return { count: Number(rows[0]?.cnt ?? 0), bytes: Number(rows[0]?.bytes ?? 0) };
  }
}
