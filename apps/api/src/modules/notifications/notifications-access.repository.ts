import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { Prisma } from '../../generated/prisma/client.js';

/** Размер чанка идентификаторов в `ANY($::uuid[])` для пакетного чтения и удаления. */
const CHUNK_SIZE = 500;
/** Размер страницы keyset-обхода пар `(user_id, source_id)`. */
const PAIRS_PAGE_SIZE = 2_000;
/** Защитный потолок выборки получателей одного источника. */
const MAX_SINGLE_SOURCE_USERS = 10_000;

/**
 * Точечный read/purge-репозиторий для обработчиков очистки уведомлений при сужении
 * прав доступа (письма, секретные проекты, перенос задач). Вынесен отдельно,
 * чтобы не перегружать основной `NotificationsRepository` (I5).
 */
@Injectable()
export class NotificationsAccessRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Возвращает уникальных пользователей с уведомлениями по одному источнику. */
  async findUserIdsBySource(sourceType: string, sourceId: string): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ user_id: string }[]>(Prisma.sql`
      SELECT DISTINCT user_id
      FROM notifications
      WHERE source_type = ${sourceType}
        AND source_id = ${sourceId}::uuid
      LIMIT ${MAX_SINGLE_SOURCE_USERS}
    `);
    return rows.map((row) => row.user_id);
  }

  /** Пакетно возвращает карту `sourceId → userIds` для множества источников (без N+1). */
  async findUserIdsBySources(
    sourceType: string,
    sourceIds: readonly string[],
  ): Promise<Map<string, string[]>> {
    const unique = [...new Set(sourceIds.filter(Boolean))];
    const bySource = new Map<string, string[]>();
    if (unique.length === 0) return bySource;

    for (let i = 0; i < unique.length; i += CHUNK_SIZE) {
      const chunk = unique.slice(i, i + CHUNK_SIZE);
      const rows = await this.prisma.$queryRaw<{ source_id: string; user_id: string }[]>(Prisma.sql`
        SELECT DISTINCT source_id, user_id
        FROM notifications
        WHERE source_type = ${sourceType}
          AND source_id = ANY(${chunk}::uuid[])
      `);
      for (const row of rows) {
        const list = bySource.get(row.source_id);
        if (list) list.push(row.user_id);
        else bySource.set(row.source_id, [row.user_id]);
      }
    }
    return bySource;
  }

  /** Постранично (keyset по `(user_id, source_id)`) возвращает все пары для списка пользователей. */
  async findSourceIdsByUsers(
    sourceType: string,
    userIds: readonly string[],
  ): Promise<Array<{ userId: string; sourceId: string }>> {
    const unique = [...new Set(userIds.filter(Boolean))];
    if (unique.length === 0) return [];

    const result: Array<{ userId: string; sourceId: string }> = [];
    for (let i = 0; i < unique.length; i += CHUNK_SIZE) {
      const userChunk = unique.slice(i, i + CHUNK_SIZE);
      let cursor: { userId: string; sourceId: string } | null = null;
      for (;;) {
        const rows: Array<{ user_id: string; source_id: string }> = cursor
          ? await this.prisma.$queryRaw<{ user_id: string; source_id: string }[]>(Prisma.sql`
              SELECT DISTINCT user_id, source_id
              FROM notifications
              WHERE source_type = ${sourceType}
                AND user_id = ANY(${userChunk}::uuid[])
                AND (user_id, source_id) > (${cursor.userId}::uuid, ${cursor.sourceId}::uuid)
              ORDER BY user_id ASC, source_id ASC
              LIMIT ${PAIRS_PAGE_SIZE}
            `)
          : await this.prisma.$queryRaw<{ user_id: string; source_id: string }[]>(Prisma.sql`
              SELECT DISTINCT user_id, source_id
              FROM notifications
              WHERE source_type = ${sourceType}
                AND user_id = ANY(${userChunk}::uuid[])
              ORDER BY user_id ASC, source_id ASC
              LIMIT ${PAIRS_PAGE_SIZE}
            `);
        if (rows.length === 0) break;
        for (const row of rows) {
          result.push({ userId: row.user_id, sourceId: row.source_id });
        }
        if (rows.length < PAIRS_PAGE_SIZE) break;
        const last = rows[rows.length - 1]!;
        cursor = { userId: last.user_id, sourceId: last.source_id };
      }
    }
    return result;
  }

  /** Пакетно удаляет уведомления набора источников у набора пользователей (возвращает уникальные `userId`). */
  async deleteBySourcesForUsers(
    sourceType: string,
    sourceIds: readonly string[],
    userIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<string[]> {
    const uniqueSources = [...new Set(sourceIds.filter(Boolean))];
    const uniqueUsers = [...new Set(userIds.filter(Boolean))];
    if (uniqueSources.length === 0 || uniqueUsers.length === 0) return [];

    const client = tx ?? this.prisma;
    const affected = new Set<string>();
    for (let i = 0; i < uniqueSources.length; i += CHUNK_SIZE) {
      const sourceChunk = uniqueSources.slice(i, i + CHUNK_SIZE);
      const rows = await client.$queryRaw<{ user_id: string }[]>(Prisma.sql`
        DELETE FROM notifications
        WHERE source_type = ${sourceType}
          AND source_id = ANY(${sourceChunk}::uuid[])
          AND user_id = ANY(${uniqueUsers}::uuid[])
        RETURNING user_id
      `);
      for (const row of rows) affected.add(row.user_id);
    }
    return [...affected];
  }

  /** Пакетно удаляет уведомления набора источников у одного пользователя (возвращает `true`, если что-то удалено). */
  async deleteByUserAndSources(
    sourceType: string,
    userId: string,
    sourceIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<boolean> {
    const uniqueSources = [...new Set(sourceIds.filter(Boolean))];
    if (uniqueSources.length === 0) return false;

    const client = tx ?? this.prisma;
    let removedAny = false;
    for (let i = 0; i < uniqueSources.length; i += CHUNK_SIZE) {
      const sourceChunk = uniqueSources.slice(i, i + CHUNK_SIZE);
      const count = await client.$executeRaw(Prisma.sql`
        DELETE FROM notifications
        WHERE source_type = ${sourceType}
          AND user_id = ${userId}::uuid
          AND source_id = ANY(${sourceChunk}::uuid[])
      `);
      if (count > 0) removedAny = true;
    }
    return removedAny;
  }
}
