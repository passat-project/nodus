import { Injectable } from '@nestjs/common';
import type { SearchSourceType } from '@nodus/contracts';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { KbSemanticChunkHit } from '../../../core/ports/kb-semantic-reader.port.js';
import { Prisma } from '../../../generated/prisma/client.js';
import {
  buildDeleteByConversationDirectSql,
  buildDeleteByConversationViaDocsSql,
  buildDeleteEditedMessageTextByIdSql,
  buildDeleteMessageTextByIdsSql,
  buildDeleteStaleAttachmentChunksBatchSql,
  buildFindExistingThreadRootsSql,
  buildFindMainFeedTextChunkKeysPageSql,
  buildFindMainFeedTextSignaturesSql,
  buildFindThreadTextSignaturesSql,
  buildInspectDocsStatusSql,
  buildLockNonConfidentialDocsSql,
  buildUpsertChunksBatchSql,
  classifySkippedChunkBatch,
  mapChatTextSignatureRows,
  mapSourceSignatureRows,
  type RawChatTextSignatureRow,
  type RawSourceSignatureRow,
} from './search-chunks-chat.sql.js';
import {
  clampInt,
  DEFAULT_HNSW_EF_SEARCH,
  DEFAULT_HNSW_MAX_SCAN_TUPLES,
  executeSearchKbChunksByVector,
} from './search-chunks-kb.sql.js';
export { DEFAULT_HNSW_EF_SEARCH, DEFAULT_HNSW_MAX_SCAN_TUPLES };
import {
  ConfidentialConflictRollback,
  StaleAttachmentConflictRollback,
  throwOnSkippedChunks,
  type LockedDocRow,
  type SearchChunkSignature,
  type SearchChunkUpsertItem,
  type SyncSourceChunksResult,
} from './search-chunks.types.js';

export {
  SearchChunkProjectionLagError,
  type SearchChunkSignature,
  type SearchChunkUpsertItem,
  type SyncSourceChunksResult,
} from './search-chunks.types.js';

/** Размер пачки строк для multi-row `INSERT ... ON CONFLICT` в `search_chunks`. */
const UPSERT_BATCH_SIZE = 50;
/** Таймаут транзакции пакетной синхронизации чанков одного источника (мс). */
const SYNC_TX_TIMEOUT_MS = 30_000;

/**
 * Репозиторий единой векторной таблицы `search_chunks` (`pgvector`, #1251, ADR-0062).
 *
 * Инкапсулирует все SQL-операции над `search_chunks`:
 * - инкрементальное чтение сигнатур `(file_id, chunk_index, content_sha256, embedding_model)`;
 * - транзакционный upsert изменённых и удаление устаревших чанков;
 * - каскадную очистку при удалении сущности, архивации БЗ или `confidential = true` (ADR-0050);
 * - векторный HNSW-поиск чанков БЗ с `hnsw.iterative_scan = relaxed_order` и `ef_search = 100`.
 */
@Injectable()
export class SearchChunksRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Читает сигнатуры существующих чанков источника для инкрементального сравнения. */
  async findSignaturesBySource(
    sourceType: SearchSourceType,
    sourceId: string,
    opts?: { attachmentsOnly?: boolean },
  ): Promise<SearchChunkSignature[]> {
    const fileFilter = opts?.attachmentsOnly ? Prisma.sql`AND file_id IS NOT NULL` : Prisma.empty;
    const rows = await this.prisma.$queryRaw<RawSourceSignatureRow[]>(Prisma.sql`
      SELECT id, source_id, file_id, chunk_index, content_sha256, embedding_model
      FROM search_chunks
      WHERE source_type = ${sourceType} AND source_id = ${sourceId}::uuid ${fileFilter}
    `);
    return mapSourceSignatureRows(rows);
  }

  /** Читает текстовые чанки основной ленты (`threadRootId IS NULL`, #1269). */
  async findMainFeedTextSignatures(
    conversationId: string,
    messageIds?: readonly string[],
  ): Promise<SearchChunkSignature[]> {
    const uniqueIds = messageIds ? [...new Set(messageIds)] : null;
    if (uniqueIds && uniqueIds.length === 0) return [];
    const sql = buildFindMainFeedTextSignaturesSql(conversationId, uniqueIds);
    return mapChatTextSignatureRows(await this.prisma.$queryRaw<RawChatTextSignatureRow[]>(sql));
  }

  /** Курсорно читает только `(id, sourceId, chunkIndex)` основной ленты для зачистки в бэкфилле без пика heap (I7, #1269). */
  async findMainFeedTextChunkKeysPage(
    conversationId: string,
    afterId: string | null,
    limit = 2_000,
  ): Promise<Array<{ id: string; sourceId: string; chunkIndex: number }>> {
    const sql = buildFindMainFeedTextChunkKeysPageSql(
      conversationId,
      afterId,
      clampInt(limit, 2_000, 1, 5_000),
    );
    const rows =
      await this.prisma.$queryRaw<Array<{ id: string; source_id: string; chunk_index: number }>>(
        sql,
      );
    return rows.map((r) => ({ id: r.id, sourceId: r.source_id, chunkIndex: r.chunk_index }));
  }

  /** Читает текстовые чанки конкретного треда беседы (`thread_root_id = <uuid>`, #1269). */
  async findThreadTextSignatures(
    conversationId: string,
    threadRootId: string,
  ): Promise<SearchChunkSignature[]> {
    const sql = buildFindThreadTextSignaturesSql(conversationId, threadRootId);
    return mapChatTextSignatureRows(await this.prisma.$queryRaw<RawChatTextSignatureRow[]>(sql));
  }

  /** Возвращает ID всех тредов беседы, имеющих чанки в `search_chunks` (включая мёртвые треды, #1269). */
  async findExistingThreadRootIdsByConversation(conversationId: string): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<Array<{ thread_root_id: string }>>(
      buildFindExistingThreadRootsSql(conversationId),
    );
    return rows.map((row) => row.thread_root_id);
  }

  /** Pre-flight проверка статуса строк в `search_documents` ДО расхода GPU (#1278). */
  async findDocIndexStatus(
    sourceType: SearchSourceType,
    sourceIds: readonly string[],
  ): Promise<{ ready: Set<string>; confidential: Set<string> }> {
    const unique = [...new Set(sourceIds)];
    const ready = new Set<string>();
    const confidential = new Set<string>();
    if (unique.length === 0) return { ready, confidential };
    const rows = await this.prisma.$queryRaw<
      Array<{ source_id: string; confidential: boolean; ai_excluded: boolean }>
    >(
      Prisma.sql`SELECT source_id, confidential, ai_excluded FROM search_documents WHERE source_type = ${sourceType} AND source_id = ANY(${unique}::uuid[])`,
    );
    for (const row of rows) {
      (row.confidential || row.ai_excluded ? confidential : ready).add(row.source_id);
    }
    return { ready, confidential };
  }

  /**
   * Синхронизирует чанки в транзакции: берёт `FOR SHARE OF d` до любых изменений (ADR-0050),
   * удаляет устаревшие строки и выполняет multi-row upsert пачками по 50.
   * При `affected < slice.length` откатывает всю транзакцию: для `confidential = true` возвращает
   * `skippedConfidential > 0` без записи части пачки, для прочих причин (лаг outbox / гонка READ COMMITTED)
   * бросает ретрайный `SearchChunkProjectionLagError` (#1269).
   */
  async syncSourceChunks(
    upserts: readonly SearchChunkUpsertItem[],
    deleteIds: readonly string[],
  ): Promise<SyncSourceChunksResult> {
    if (upserts.length === 0 && deleteIds.length === 0) {
      return { inserted: 0, skippedConfidential: 0 };
    }
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          // Физический MVCC-замок `FOR SHARE OF d` берём ДО `DELETE`/`INSERT` в едином порядке `(source_type, source_id)`.
          // Проверяем 100% покрытие замком и `confidential = false` сразу до записи, чтобы исключить
          // MVCC-гонку под `READ COMMITTED` при лаге outbox или параллельном включении конфиденциальности (ADR-0050).
          const lockSql = buildLockNonConfidentialDocsSql(upserts);
          if (lockSql) {
            const lockedDocs = await tx.$queryRaw<LockedDocRow[]>(lockSql);
            const preCheck = classifySkippedChunkBatch(upserts, lockedDocs);
            throwOnSkippedChunks(
              preCheck,
              `Search projection lag: ${preCheck.missing} chunk(s) missing in search_documents before FOR SHARE`,
            );
          }
          if (deleteIds.length > 0) {
            await tx.$executeRaw(Prisma.sql`
              DELETE FROM search_chunks WHERE id = ANY(${[...deleteIds]}::uuid[])
            `);
          }
          let inserted = 0;
          for (let offset = 0; offset < upserts.length; offset += UPSERT_BATCH_SIZE) {
            const slice = upserts.slice(offset, offset + UPSERT_BATCH_SIZE);
            const affected = await tx.$executeRaw(buildUpsertChunksBatchSql(slice));
            inserted += affected;
            if (affected < slice.length) {
              const inspectSql = buildInspectDocsStatusSql(slice);
              const docs = inspectSql ? await tx.$queryRaw<LockedDocRow[]>(inspectSql) : [];
              const classified = classifySkippedChunkBatch(slice, docs);
              // Если документ не скрыт и fileId ещё в `attachment_file_ids`, но INSERT пропустил строку —
              // сработала DB-гарда `file_objects / file_text_pages` (удаление или очистка текста, #1709).
              if (
                classified.confidential === 0 &&
                classified.staleAttachments === 0 &&
                classified.missing === 0 &&
                slice.some((item) => item.fileId !== null)
              ) {
                classified.staleAttachments = slice.length - affected;
              }
              throwOnSkippedChunks(
                classified,
                `Search projection lag: ${slice.length - affected} chunk(s) skipped in search_documents`,
                true,
              );
            }
          }
          return { inserted, skippedConfidential: 0 };
        },
        { timeout: SYNC_TX_TIMEOUT_MS },
      );
    } catch (error) {
      if (error instanceof ConfidentialConflictRollback) {
        return { inserted: 0, skippedConfidential: error.skippedCount };
      }
      if (error instanceof StaleAttachmentConflictRollback) {
        return { inserted: 0, skippedConfidential: 0, skippedStaleAttachments: error.skippedCount };
      }
      throw error;
    }
  }

  /** Немедленно удаляет все чанки источника (удаление, tombstone или `confidential = true`, ADR-0050). */
  deleteBySource(sourceType: SearchSourceType, sourceId: string): Promise<number> {
    return this.prisma.$executeRaw(
      Prisma.sql`DELETE FROM search_chunks WHERE source_type = ${sourceType} AND source_id = ${sourceId}::uuid`,
    );
  }

  /** Батчево удаляет все чанки указанных источников одного типа (без N последовательных запросов, #1269). */
  async deleteBySources(
    sourceType: SearchSourceType,
    sourceIds: readonly string[],
  ): Promise<number> {
    const unique = [...new Set(sourceIds)];
    return unique.length === 0
      ? 0
      : this.prisma.$executeRaw(
          Prisma.sql`DELETE FROM search_chunks WHERE source_type = ${sourceType} AND source_id = ANY(${unique}::uuid[])`,
        );
  }

  /** Синхронно удаляет текстовые чанки удалённых/конфиденциальных сообщений (#1269). */
  async deleteMessageTextByMessageIds(messageIds: readonly string[]): Promise<number> {
    const unique = [...new Set(messageIds)];
    return unique.length === 0
      ? 0
      : this.prisma.$executeRaw(buildDeleteMessageTextByIdsSql(unique));
  }

  /** Синхронно удаляет затронутый при редактировании текст (в треде — только 0-й чанк, #1269). */
  deleteEditedMessageTextById(messageId: string): Promise<number> {
    return this.prisma.$executeRaw(buildDeleteEditedMessageTextByIdSql(messageId));
  }

  /** Удаляет все векторные чанки беседы и сбрасывает её водяной знак бэкфилла (ADR-0050, #1269). */
  async deleteByConversation(conversationId: string): Promise<number> {
    return this.prisma.$transaction(
      async (tx) => {
        const direct = await tx.$executeRaw(buildDeleteByConversationDirectSql(conversationId));
        const viaDocs = await tx.$executeRaw(buildDeleteByConversationViaDocsSql(conversationId));
        await tx.$executeRaw(Prisma.sql`
          DELETE FROM search_chat_backfill_state
          WHERE conversation_id = ${conversationId}::uuid
        `);
        return direct + viaDocs;
      },
      // Таймаут согласован с `SYNC_TX_TIMEOUT_MS` (30 с) при конкурентном `syncSourceChunks` (#1269).
      { timeout: SYNC_TX_TIMEOUT_MS },
    );
  }

  /** Фиксирует завершённый бэкфилл беседы, если в `search_documents` нет её конфиденциальных сообщений (ADR-0050, #1269). */
  async markChatBackfillCompleted(conversationId: string, embeddingModel: string): Promise<void> {
    await this.prisma.$executeRaw(Prisma.sql`
      INSERT INTO search_chat_backfill_state (conversation_id, embedding_model, completed_at)
      SELECT ${conversationId}::uuid, ${embeddingModel}, now()
      WHERE NOT EXISTS (
        SELECT 1 FROM search_documents
        WHERE source_type = 'message' AND conversation_id = ${conversationId}::uuid
          AND (confidential = true OR ai_excluded = true)
      )
      ON CONFLICT (conversation_id)
      DO UPDATE SET embedding_model = EXCLUDED.embedding_model, completed_at = now()
    `);
  }

  /** Немедленно удаляет все чанки, связанные с указанными файлами (ADR-0050 / удаление файла). */
  async deleteByFileIds(fileIds: readonly string[]): Promise<number> {
    const unique = [...new Set(fileIds)];
    return unique.length === 0
      ? 0
      : this.prisma.$executeRaw(
          Prisma.sql`DELETE FROM search_chunks WHERE file_id = ANY(${unique}::uuid[])`,
        );
  }

  /** Удаляет чанки отвязанных вложений источника (file_id не входит в актуальный список). */
  async deleteStaleAttachmentChunks(
    sourceType: SearchSourceType,
    sourceId: string,
    activeFileIds: readonly string[],
  ): Promise<number> {
    const unique = [...new Set(activeFileIds)];
    const keepFilter =
      unique.length > 0 ? Prisma.sql`AND NOT (file_id = ANY(${unique}::uuid[]))` : Prisma.empty;
    return this.prisma.$executeRaw(
      Prisma.sql`DELETE FROM search_chunks WHERE source_type = ${sourceType} AND source_id = ${sourceId}::uuid AND file_id IS NOT NULL ${keepFilter}`,
    );
  }

  /** Батчево удаляет чанки отвязанных вложений пачки источников одним запросом (W11-08, #1709). */
  async deleteStaleAttachmentChunksBatch(
    entries: readonly {
      sourceType: SearchSourceType;
      sourceId: string;
      activeFileIds: readonly string[];
    }[],
  ): Promise<number> {
    return entries.length === 0
      ? 0
      : this.prisma.$executeRaw(buildDeleteStaleAttachmentChunksBatchSql(entries));
  }

  /** Удаляет все чанки статей указанной Базы знаний (архивация БЗ). */
  async deleteBySpace(spaceId: string): Promise<number> {
    return this.prisma.$executeRaw(Prisma.sql`
      DELETE FROM search_chunks sc USING search_documents doc
      WHERE sc.source_type = 'kb_page' AND doc.source_type = 'kb_page'
        AND sc.source_id = doc.source_id AND doc.space_id = ${spaceId}::uuid
    `);
  }

  /** Векторный HNSW-поиск чанков БЗ (pre-filter `spaceIds`, `confidential/ai_excluded`, `secretProjectIds`, вложения и модель). */
  searchKbChunksByVector(opts: {
    queryVector: readonly number[];
    spaceIds: readonly string[];
    secretProjectIds?: readonly string[];
    embeddingModel?: string;
    limit?: number;
    efSearch?: number;
  }): Promise<KbSemanticChunkHit[]> {
    return executeSearchKbChunksByVector(this.prisma, opts);
  }
}
