import { Injectable } from '@nestjs/common';
import type { SearchSourceType } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { buildDeleteByConversationDirectSql } from './chunks/search-chunks-chat.sql.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import type { SearchSourceRow } from '../../core/ports/search-source.port.js';
import {
  cleanupDocumentFilesOnRemoveTx,
  cleanupDocumentFilesOnSweep,
  findLinkedFileIdsByProjectSql,
  findLinkedFileIdsBySourceSql,
  syncSearchDocumentFilesTx,
} from './search-index-files.sql.js';

/**
 * Запись/удаление строк проекции (#952, Р6). Prisma — только здесь
 * (patterns.md: repository pattern); сканирование и решения — в
 * `SearchIndexService`.
 *
 * Идемпотентность: `ON CONFLICT (source_type, source_id) DO UPDATE ... WHERE
 * excluded.source_updated_at >= search_documents.source_updated_at` — повтор
 * и перестановка событий не откатывают строку назад.
 */
/** Минимальный интервал фоновой очистки просроченных tombstones в рантайме (1 ч, #1709). */
const TOMBSTONE_PRUNE_INTERVAL_MS = 3_600_000;
/** Максимум строк (и advisory-локов) за одну транзакцию массового удаления (`max_locks_per_transaction`, #1709). */
const REMOVE_BATCH_LIMIT = 200;

@Injectable()
export class SearchIndexRepository {
  private lastTombstonePruneAt = 0;

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Одна транзакция на пачку: 100 строк — атомарно.
   * Детерминированный порядок `(type ASC, id ASC)` совпадает с `FOR SHARE OF d` в
   * `buildLockNonConfidentialDocsSql`, а транзакционные advisory-локи исключают write skew
   * между параллельными `apply` и `remove` под `READ COMMITTED` (#1269, #1709).
   */
  async apply(
    documents: readonly SearchSourceRow[],
    opts?: { clearTombstones?: boolean },
  ): Promise<void> {
    if (documents.length === 0) return;
    // Дедупликация по (type, id) обязательна для multi-row INSERT ... ON CONFLICT DO UPDATE:
    // повтор одного ключа в одном операторе вызывает в PostgreSQL ошибку 21000 (#1431).
    const deduped = new Map<string, SearchSourceRow>();
    for (const doc of documents) {
      const key = `${doc.type}:${doc.id}`;
      const existing = deduped.get(key);
      if (!existing || doc.sourceUpdatedAt.getTime() >= existing.sourceUpdatedAt.getTime()) {
        deduped.set(key, doc);
      }
    }
    const sorted = [...deduped.values()].sort(
      (a, b) =>
        (a.type < b.type ? -1 : a.type > b.type ? 1 : 0) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
    await this.prisma.$transaction(
      async (tx) => {
        await this.lockDocKeys(
          tx,
          sorted.map((doc) => `${doc.type}:${doc.id}`),
        );
        if (opts?.clearTombstones) {
          const pairs = sorted.map((doc) => Prisma.sql`(${doc.type}::text, ${doc.id}::uuid)`);
          await tx.$executeRaw(Prisma.sql`
            DELETE FROM search_tombstones t
            USING (VALUES ${Prisma.join(pairs, ', ')}) AS v(source_type, source_id)
            WHERE t.source_type = v.source_type AND t.source_id = v.source_id
          `);
        }
        // Единый многострочный INSERT с сохранением детерминированного порядка (type ASC, id ASC) (#1431)
        // и проверкой `search_tombstones` (#1709): устаревший снимок reindex не воскрешает удалённую строку.
        const values = sorted.map(
          (doc) => Prisma.sql`(
            ${doc.type}::text, ${doc.id}::uuid, ${doc.title}::text, ${doc.body}::text, ${doc.keywords}::text,
            ${doc.projectId}::uuid, ${doc.spaceId ?? null}::uuid, ${doc.conversationId}::uuid,
            ${doc.counterpartyId}::uuid,
            ${doc.authorId}::uuid, ${this.uuidArray(doc.participantIds)},
            ${this.uuidArray(doc.attachmentFileIds ?? [])},
            ${doc.confidential}::boolean, ${Boolean(doc.aiExcluded || doc.confidential)}::boolean,
            ${doc.registered}::boolean, ${doc.aclKind}::text,
            ${JSON.stringify(doc.payload)}::jsonb, ${doc.sourceCreatedAt}::timestamptz, ${doc.sourceUpdatedAt}::timestamptz
          )`,
        );
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO search_documents (
            source_type, source_id, title, body, keywords, project_id, space_id, conversation_id,
            counterparty_id, author_id, participant_ids, attachment_file_ids, confidential, ai_excluded, registered, acl_kind,
            payload, source_created_at, source_updated_at, indexed_at
          )
          SELECT v.source_type, v.source_id, v.title, v.body, v.keywords, v.project_id, v.space_id, v.conversation_id,
                 v.counterparty_id, v.author_id, v.participant_ids, v.attachment_file_ids, v.confidential, v.ai_excluded,
                 v.registered, v.acl_kind, v.payload, v.source_created_at, v.source_updated_at, CURRENT_TIMESTAMP
          FROM (VALUES ${Prisma.join(values, ', ')}) AS v (
            source_type, source_id, title, body, keywords, project_id, space_id, conversation_id,
            counterparty_id, author_id, participant_ids, attachment_file_ids, confidential, ai_excluded, registered, acl_kind,
            payload, source_created_at, source_updated_at
          )
          WHERE NOT EXISTS (
            SELECT 1 FROM search_tombstones t
            WHERE t.source_type = v.source_type
              AND t.source_id = v.source_id
              AND t.deleted_at >= v.source_updated_at
          )
          ON CONFLICT (source_type, source_id) DO UPDATE SET
            title = EXCLUDED.title,
            body = EXCLUDED.body,
            keywords = EXCLUDED.keywords,
            project_id = EXCLUDED.project_id,
            space_id = EXCLUDED.space_id,
            conversation_id = EXCLUDED.conversation_id,
            counterparty_id = EXCLUDED.counterparty_id,
            author_id = EXCLUDED.author_id,
            participant_ids = EXCLUDED.participant_ids,
            attachment_file_ids = EXCLUDED.attachment_file_ids,
            confidential = EXCLUDED.confidential,
            ai_excluded = EXCLUDED.ai_excluded,
            registered = EXCLUDED.registered,
            acl_kind = EXCLUDED.acl_kind,
            payload = EXCLUDED.payload,
            source_created_at = EXCLUDED.source_created_at,
            source_updated_at = EXCLUDED.source_updated_at,
            indexed_at = CURRENT_TIMESTAMP
          WHERE EXCLUDED.source_updated_at >= search_documents.source_updated_at
        `);
        await syncSearchDocumentFilesTx(tx, sorted);
      },
      // Таймаут согласован с `SYNC_TX_TIMEOUT_MS` (30 с) при ожидании снятия `FOR SHARE OF d` (#1269).
      { timeout: 30_000 },
    );
  }

  /** Tombstone: источника больше нет — фиксируем надгробие (TTL 24 ч, #1709) под advisory-локом
   *  и удаляем строку проекции, если она не новее tombstone. Защищает от воскрешения при гонке с reindex. */
  async remove(type: SearchSourceType, id: string, sourceUpdatedAt: Date): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.lockDocKeys(tx, [`${type}:${id}`]);
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO search_tombstones (source_type, source_id, deleted_at)
        VALUES (${type}, ${id}::uuid, ${sourceUpdatedAt})
        ON CONFLICT (source_type, source_id) DO UPDATE SET
          deleted_at = GREATEST(search_tombstones.deleted_at, EXCLUDED.deleted_at)
      `);
      await tx.$executeRaw(Prisma.sql`
        DELETE FROM search_documents
        WHERE source_type = ${type} AND source_id = ${id}::uuid
          AND source_updated_at <= ${sourceUpdatedAt}
      `);
      await cleanupDocumentFilesOnRemoveTx(tx, type, id);
    });
    this.maybePruneExpiredTombstones();
  }

  /**
   * Атомарно и идемпотентно удаляет индексированные статьи БЗ и их векторные чанки (при архивации БЗ, #1208, #1269, #1709):
   * батчами по `REMOVE_BATCH_LIMIT` строк на транзакцию берёт отсортированные `lockDocKeys`, удаляет
   * пачку из `search_documents`, пишет `search_tombstones` и сносит соответствующие `search_chunks`.
   */
  async removeBySpace(spaceId: string): Promise<string[]> {
    const allRemoved: string[] = [];
    for (;;) {
      const { previewCount, ids: batchIds } = await this.prisma.$transaction(
        async (tx) => {
          const preview = await tx.$queryRaw<Array<{ source_id: string }>>(Prisma.sql`
            SELECT source_id FROM search_documents
            WHERE source_type = 'kb_page' AND space_id = ${spaceId}::uuid
            ORDER BY source_id ASC
            LIMIT ${REMOVE_BATCH_LIMIT}
          `);
          if (preview.length === 0) return { previewCount: 0, ids: [] as string[] };
          const candidateIds = preview.map((row) => row.source_id);
          await this.lockDocKeys(
            tx,
            candidateIds.map((id) => `kb_page:${id}`),
          );
          const rows = await tx.$queryRaw<Array<{ source_id: string }>>(Prisma.sql`
            DELETE FROM search_documents
            WHERE source_type = 'kb_page'
              AND space_id = ${spaceId}::uuid
              AND source_id = ANY(${candidateIds}::uuid[])
            RETURNING source_id
          `);
          const ids = rows.map((row) => row.source_id);
          if (ids.length > 0) {
            await tx.$executeRaw(Prisma.sql`
              INSERT INTO search_tombstones (source_type, source_id, deleted_at)
              SELECT 'kb_page', id, CURRENT_TIMESTAMP
              FROM unnest(${ids}::uuid[]) AS id
              ON CONFLICT (source_type, source_id) DO UPDATE SET
                deleted_at = GREATEST(search_tombstones.deleted_at, EXCLUDED.deleted_at)
            `);
            await tx.$executeRaw(Prisma.sql`
              DELETE FROM search_chunks
              WHERE source_type = 'kb_page' AND source_id = ANY(${ids}::uuid[])
            `);
            await tx.$executeRaw(Prisma.sql`
              DELETE FROM search_document_files
              WHERE source_type = 'kb_page' AND source_id = ANY(${ids}::uuid[])
            `);
          }
          return { previewCount: preview.length, ids };
        },
        { timeout: 30_000 },
      );
      allRemoved.push(...batchIds);
      if (previewCount < REMOVE_BATCH_LIMIT) break;
    }
    this.maybePruneExpiredTombstones();
    return allRemoved;
  }

  /**
   * Полная очистка поисковых документов, векторных чанков и состояния бэкфилла
   * для удалённой администратором беседы (#1688, #1709): батчи по `REMOVE_BATCH_LIMIT`
   * исключают исчерпание `max_locks_per_transaction` на крупных беседах.
   */
  async removeByConversation(conversationId: string): Promise<number> {
    let totalRemoved = 0;
    for (;;) {
      const { previewCount, count: batchCount } = await this.prisma.$transaction(
        async (tx) => {
          const preview = await tx.$queryRaw<Array<{ source_type: string; source_id: string }>>(
            Prisma.sql`
              SELECT source_type, source_id FROM search_documents
              WHERE conversation_id = ${conversationId}::uuid
              ORDER BY source_type ASC, source_id ASC
              LIMIT ${REMOVE_BATCH_LIMIT}
            `,
          );
          if (preview.length === 0) return { previewCount: 0, count: 0 };
          await this.lockDocKeys(
            tx,
            preview.map((row) => `${row.source_type}:${row.source_id}`),
          );
          const pairs = preview.map(
            (row) => Prisma.sql`(${row.source_type}::text, ${row.source_id}::uuid)`,
          );
          const rows = await tx.$queryRaw<Array<{ source_type: string; source_id: string }>>(
            Prisma.sql`
              DELETE FROM search_documents d
              USING (VALUES ${Prisma.join(pairs, ', ')}) AS v(source_type, source_id)
              WHERE d.source_type = v.source_type
                AND d.source_id = v.source_id
                AND d.conversation_id = ${conversationId}::uuid
              RETURNING d.source_type, d.source_id
            `,
          );
          const messageIds = rows
            .filter((row) => row.source_type === 'message')
            .map((row) => row.source_id);
          if (messageIds.length > 0) {
            await tx.$executeRaw(Prisma.sql`
              INSERT INTO search_tombstones (source_type, source_id, deleted_at)
              SELECT 'message', id, CURRENT_TIMESTAMP
              FROM unnest(${messageIds}::uuid[]) AS id
              ON CONFLICT (source_type, source_id) DO UPDATE SET
                deleted_at = GREATEST(search_tombstones.deleted_at, EXCLUDED.deleted_at)
            `);
            await tx.$executeRaw(Prisma.sql`
              DELETE FROM search_chunks
              WHERE source_type = 'message' AND source_id = ANY(${messageIds}::uuid[])
            `);
            await tx.$executeRaw(Prisma.sql`
              DELETE FROM search_document_files
              WHERE source_type = 'message' AND source_id = ANY(${messageIds}::uuid[])
            `);
          }
          return { previewCount: preview.length, count: rows.length };
        },
        { timeout: 30_000 },
      );
      totalRemoved += batchCount;
      if (previewCount < REMOVE_BATCH_LIMIT) break;
    }
    await this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw(buildDeleteByConversationDirectSql(conversationId));
        await tx.$executeRaw(Prisma.sql`
          DELETE FROM search_chat_backfill_state
          WHERE conversation_id = ${conversationId}::uuid
        `);
      },
      { timeout: 30_000 },
    );
    this.maybePruneExpiredTombstones();
    return totalRemoved;
  }

  async count(): Promise<number> {
    return this.prisma.searchDocument.count();
  }

  /** Текущее время сервера БД для mark-and-sweep перестроения без рассинхрона часов (#1709). */
  async dbNow(): Promise<Date> {
    const rows = await this.prisma.$queryRaw<Array<{ now: Date }>>(
      Prisma.sql`SELECT CURRENT_TIMESTAMP AS now`,
    );
    return rows[0]?.now ?? new Date();
  }

  /** Mark-and-sweep очистка устаревших строк типа после полного скана (`--rebuild` без окна пустоты, #1709). */
  async sweepStaleBefore(type: SearchSourceType, startedAt: Date): Promise<number> {
    const removed = await this.prisma.$executeRaw(Prisma.sql`
      DELETE FROM search_documents
      WHERE source_type = ${type}
        AND indexed_at < ${startedAt}
    `);
    await cleanupDocumentFilesOnSweep(this.prisma, type);
    return removed;
  }

  /** Возвращает уникальные `file_id`, связанные с родительскими документами указанного проекта (#1833). */
  findLinkedFileIdsByProject(projectId: string): Promise<string[]> {
    return findLinkedFileIdsByProjectSql(this.prisma, projectId);
  }

  /** Возвращает уникальные `file_id`, связанные с конкретным родительским документом (#1833). */
  findLinkedFileIdsBySource(sourceType: SearchSourceType, sourceId: string): Promise<string[]> {
    return findLinkedFileIdsBySourceSql(this.prisma, sourceType, sourceId);
  }

  /** Удаляет просроченные tombstones старше `ttlHours` часов (по умолчанию 24 ч, #1709). */
  async pruneExpiredTombstones(ttlHours = 24): Promise<number> {
    const cutoff = new Date(Date.now() - ttlHours * 3_600_000);
    return this.prisma.$executeRaw(Prisma.sql`
      DELETE FROM search_tombstones
      WHERE deleted_at < ${cutoff}
    `);
  }

  /** Берёт транзакционные advisory-локи по отсортированным ключам `type:id` для сериализации `apply` и `remove` (#1709). */
  private async lockDocKeys(tx: Prisma.TransactionClient, keys: readonly string[]): Promise<void> {
    if (keys.length === 0) return;
    const sorted = [...new Set(keys)].sort();
    await tx.$executeRaw(Prisma.sql`
      SELECT pg_advisory_xact_lock(hashtext('search_doc:' || k))
      FROM unnest(${sorted}::text[]) AS k
    `);
  }

  /** Запускает best-effort очистку просроченных tombstones не чаще раза в час (#1709). */
  private maybePruneExpiredTombstones(): void {
    const now = Date.now();
    if (now - this.lastTombstonePruneAt < TOMBSTONE_PRUNE_INTERVAL_MS) return;
    this.lastTombstonePruneAt = now;
    void this.pruneExpiredTombstones().catch(() => undefined);
  }

  /** Единый array-параметр `$1::uuid[]` (#1264). */
  private uuidArray(ids: readonly string[]): Prisma.Sql {
    if (ids.length === 0) return Prisma.sql`ARRAY[]::uuid[]`;
    return Prisma.sql`${[...ids]}::uuid[]`;
  }
}
