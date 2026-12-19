import { Injectable } from '@nestjs/common';
import type { SearchSourceType } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { buildDeleteByConversationDirectSql } from './chunks/search-chunks-chat.sql.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import type { SearchSourceRow } from '../../core/ports/search-source.port.js';

/**
 * Запись/удаление строк проекции (#952, Р6). Prisma — только здесь
 * (patterns.md: repository pattern); сканирование и решения — в
 * `SearchIndexService`.
 *
 * Идемпотентность: `ON CONFLICT (source_type, source_id) DO UPDATE ... WHERE
 * excluded.source_updated_at >= search_documents.source_updated_at` — повтор
 * и перестановка событий не откатывают строку назад.
 */
@Injectable()
export class SearchIndexRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Одна транзакция на пачку: 100 строк — атомарно.
   * Детерминированный порядок `(type ASC, id ASC)` совпадает с `FOR SHARE OF d` в
   * `buildLockNonConfidentialDocsSql` и исключает deadlock `40P01` (#1269).
   */
  async apply(documents: readonly SearchSourceRow[]): Promise<void> {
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
        // Единый многострочный INSERT с сохранением детерминированного порядка (type ASC, id ASC) (#1431):
        // заменяет до 100 отдельных round-trip запросов одним оператором без проблем UNNEST с uuid[] разной длины.
        const values = sorted.map(
          (doc) => Prisma.sql`(
            ${doc.type}, ${doc.id}::uuid, ${doc.title}, ${doc.body}, ${doc.keywords},
            ${doc.projectId}::uuid, ${doc.spaceId ?? null}::uuid, ${doc.conversationId}::uuid,
            ${doc.counterpartyId}::uuid,
            ${doc.authorId}::uuid, ${this.uuidArray(doc.participantIds)},
            ${this.uuidArray(doc.attachmentFileIds ?? [])},
            ${doc.confidential}, ${doc.registered}, ${doc.aclKind},
            ${JSON.stringify(doc.payload)}::jsonb, ${doc.sourceCreatedAt}, ${doc.sourceUpdatedAt},
            CURRENT_TIMESTAMP
          )`,
        );
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO search_documents (
            source_type, source_id, title, body, keywords, project_id, space_id, conversation_id,
            counterparty_id, author_id, participant_ids, attachment_file_ids, confidential, registered, acl_kind,
            payload, source_created_at, source_updated_at, indexed_at
          ) VALUES ${Prisma.join(values, ', ')}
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
            registered = EXCLUDED.registered,
            acl_kind = EXCLUDED.acl_kind,
            payload = EXCLUDED.payload,
            source_created_at = EXCLUDED.source_created_at,
            source_updated_at = EXCLUDED.source_updated_at,
            indexed_at = CURRENT_TIMESTAMP
          WHERE EXCLUDED.source_updated_at >= search_documents.source_updated_at
        `);
      },
      // Таймаут согласован с `SYNC_TX_TIMEOUT_MS` (30 с) при ожидании снятия `FOR SHARE OF d` (#1269).
      { timeout: 30_000 },
    );
  }

  /** Tombstone: источника больше нет — удалить строку, но только если она не
   *  новее самого tombstone. At-least-once доставка иначе стирала бы свежую
   *  живую строку старым удалением (R6, замечание code-reviewer #952). */
  async remove(type: SearchSourceType, id: string, sourceUpdatedAt: Date): Promise<void> {
    await this.prisma.$executeRaw(Prisma.sql`
      DELETE FROM search_documents
      WHERE source_type = ${type} AND source_id = ${id}::uuid
        AND source_updated_at <= ${sourceUpdatedAt}
    `);
  }

  /**
   * Атомарно и идемпотентно удаляет индексированные статьи БЗ и их векторные чанки (при архивации БЗ, #1208, #1269):
   * два отдельных SQL-оператора в одной `READ COMMITTED` транзакции — первый лочит `ORDER BY source_id ASC FOR UPDATE`
   * и сносит `search_documents`, а второй получает свежий MVCC-снимок ПОСЛЕ коммита всех ожидающих `syncSourceChunks`
   * (в отличие от single-snapshot data-modifying CTE в PG §7.8.2) и гарантированно сносит все чанки без сирот в HNSW.
   */
  async removeBySpace(spaceId: string): Promise<string[]> {
    return this.prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<Array<{ source_id: string }>>(Prisma.sql`
          WITH doomed AS (
            SELECT source_id
            FROM search_documents
            WHERE source_type = 'kb_page' AND space_id = ${spaceId}::uuid
            ORDER BY source_id ASC
            FOR UPDATE
          )
          DELETE FROM search_documents d
          USING doomed
          WHERE d.source_type = 'kb_page' AND d.source_id = doomed.source_id
          RETURNING d.source_id
        `);
        const removedIds = rows.map((row) => row.source_id);
        if (removedIds.length > 0) {
          await tx.$executeRaw(Prisma.sql`
            DELETE FROM search_chunks
            WHERE source_type = 'kb_page' AND source_id = ANY(${removedIds}::uuid[])
          `);
        }
        return removedIds;
      },
      { timeout: 30_000 },
    );
  }

  /**
   * Полная очистка поисковых документов, векторных чанков и состояния бэкфилла
   * для удалённой администратором беседы (#1688): зеркально `removeBySpace` —
   * сначала лочит и удаляет `search_documents` (`FOR UPDATE`), затем в свежих
   * операторах транзакции сносит чанки по partial-индексу и возвращённым ID
   * (закрывает гонку `FOR SHARE` с параллельным `syncSourceChunks`).
   */
  async removeByConversation(conversationId: string): Promise<number> {
    return this.prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<Array<{ source_type: string; source_id: string }>>(
          Prisma.sql`
            WITH doomed AS (
              SELECT source_type, source_id
              FROM search_documents
              WHERE conversation_id = ${conversationId}::uuid
              ORDER BY source_type ASC, source_id ASC
              FOR UPDATE
            )
            DELETE FROM search_documents d
            USING doomed
            WHERE d.source_type = doomed.source_type AND d.source_id = doomed.source_id
            RETURNING d.source_type, d.source_id
          `,
        );
        await tx.$executeRaw(buildDeleteByConversationDirectSql(conversationId));
        const messageIds = rows
          .filter((row) => row.source_type === 'message')
          .map((row) => row.source_id);
        if (messageIds.length > 0) {
          await tx.$executeRaw(Prisma.sql`
            DELETE FROM search_chunks
            WHERE source_type = 'message' AND source_id = ANY(${messageIds}::uuid[])
          `);
        }
        await tx.$executeRaw(Prisma.sql`
          DELETE FROM search_chat_backfill_state
          WHERE conversation_id = ${conversationId}::uuid
        `);
        return rows.length;
      },
      { timeout: 30_000 },
    );
  }

  async count(): Promise<number> {
    return this.prisma.searchDocument.count();
  }

  /** Единый array-параметр `$1::uuid[]` (#1264). */
  private uuidArray(ids: readonly string[]): Prisma.Sql {
    if (ids.length === 0) return Prisma.sql`ARRAY[]::uuid[]`;
    return Prisma.sql`${[...ids]}::uuid[]`;
  }
}
