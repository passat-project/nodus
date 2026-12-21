import type { PreparedSearchChunk } from './search-chunker.js';

/** Сигнатура существующего чанка в БД для инкрементального диффа. */
export interface SearchChunkSignature {
  id: string;
  sourceId?: string;
  fileId: string | null;
  chunkIndex: number;
  contentSha256: string;
  embeddingModel: string;
  clusterMessageIds?: string[];
}

/** Чанк с вычисленным вектором, готовый к upsert в `search_chunks`. */
export interface SearchChunkUpsertItem extends PreparedSearchChunk {
  embeddingModel: string;
  embedding: readonly number[];
}

/** Итог транзакционной записи чанков (`skippedConfidential` = ADR-0050, `skippedStaleAttachments` = расхождение `attachment_file_ids`). */
export interface SyncSourceChunksResult {
  inserted: number;
  skippedConfidential: number;
  skippedStaleAttachments?: number;
}

/** Строка статуса родителя из `search_documents` под `FOR SHARE OF d` (ADR-0050, #1269, #1709). */
export type LockedDocRow = {
  source_type: string;
  source_id: string;
  confidential: boolean;
  ai_excluded?: boolean;
  attachment_file_ids?: string[] | null;
};

/** Ретрайная ошибка лага outbox-проекции: родителя ещё нет в `search_documents` (#1269). */
export class SearchChunkProjectionLagError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SearchChunkProjectionLagError';
  }
}

/** Внутренний сигнал отката транзакции `syncSourceChunks` при гонке ADR-0050 (`confidential = true`). */
export class ConfidentialConflictRollback extends Error {
  constructor(readonly skippedCount: number) {
    super('Confidential conflict rollback');
  }
}

/** Внутренний сигнал отката `syncSourceChunks` при расхождении `attachment_file_ids` у неконфиденциального родителя (#1269). */
export class StaleAttachmentConflictRollback extends Error {
  constructor(readonly skippedCount: number) {
    super('Stale attachment conflict rollback');
  }
}

/** Проверяет итог `classifySkippedChunkBatch` и откатывает транзакцию с точным типом конфликта (#1269). */
export function throwOnSkippedChunks(
  check: { confidential: number; staleAttachments: number; missing: number },
  lagMessage: string,
  requireAllPresent = false,
): void {
  if (check.confidential > 0) throw new ConfidentialConflictRollback(check.confidential);
  if (check.staleAttachments > 0) throw new StaleAttachmentConflictRollback(check.staleAttachments);
  if (requireAllPresent || check.missing > 0) throw new SearchChunkProjectionLagError(lagMessage);
}
