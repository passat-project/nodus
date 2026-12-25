import type { SearchSourceType } from '@nodus/contracts';

import {
  SEARCH_SOURCE_LIMITS,
  type SearchScanCursor,
  type SearchSourceDocument,
  type SearchSourceRow,
} from '../../core/ports/search-source.port.js';
import { SEARCH_EMBED_PRIORITY } from './chunks/search-embed.queue.js';
import { extractDotTokenKeywords } from './search-compound-tokens.js';
import { clampSearchText } from './search-text.js';

/** Типы сущностей, способных нести файловые вложения в `search_chunks` (письма, сообщения, БЗ, задачи, файлы). */
const ATTACHMENT_BEARING_TYPES = new Set<SearchSourceType>([
  'letter',
  'message',
  'kb_page',
  'task',
  'file',
]);

/** Результат классификации пачки документов перед записью в `search_documents` и `search_chunks`. */
export interface PartitionedSearchApplyBatch {
  rows: SearchSourceRow[];
  tombstones: Array<{ type: SearchSourceType; id: string; sourceUpdatedAt: Date }>;
  deleteByType: Map<SearchSourceType, string[]>;
  deletedOrConfMsgIds: string[];
  confidentialConversations: Set<string>;
  activeConversations: Set<string>;
  /** Уникальные `fileId` из `linkedFileIds` родительских документов для автодоиндексации `file` (#1833). */
  linkedFileIdsToSync: Set<string>;
  staleAttachmentChecks: Array<{
    sourceType: SearchSourceType;
    sourceId: string;
    activeFileIds: readonly string[];
  }>;
  sourcesToEnqueue: Array<{ sourceType: SearchSourceType; sourceId: string }>;
}

/**
 * Раскладывает пачку `SearchSourceDocument[]` по категориям синхронизации `search_documents` и `search_chunks`:
 * активные строки с обрезанным текстом, tombstones, конфиденциальные/ИИ-исключённые, очистка вложений и постановка в очередь.
 */
export function partitionSearchDocumentsForApply(
  documents: readonly SearchSourceDocument[],
  embedPriority: number,
  scheduleChatBackfill: boolean,
): PartitionedSearchApplyBatch {
  const rows: SearchSourceRow[] = [];
  const confidentialConversations = new Set<string>();
  const activeConversations = new Set<string>();
  const deleteByType = new Map<SearchSourceType, string[]>();
  const deletedOrConfMsgIds: string[] = [];
  const tombstones: Array<{ type: SearchSourceType; id: string; sourceUpdatedAt: Date }> = [];
  const linkedFileIdsToSync = new Set<string>();
  const staleAttachmentChecks: PartitionedSearchApplyBatch['staleAttachmentChecks'] = [];
  const sourcesToEnqueue: PartitionedSearchApplyBatch['sourcesToEnqueue'] = [];

  const addDelete = (type: SearchSourceType, id: string): void => {
    const list = deleteByType.get(type);
    if (list) list.push(id);
    else deleteByType.set(type, [id]);
    if (type === 'message') deletedOrConfMsgIds.push(id);
  };

  for (const document of documents) {
    if ('deleted' in document) {
      addDelete(document.type, document.id);
      tombstones.push({
        type: document.type,
        id: document.id,
        sourceUpdatedAt: document.sourceUpdatedAt,
      });
      continue;
    }
    // Сканируем также `document.keywords`, куда провайдеры кладут текстовые и ссылочные кастомные атрибуты (#1395, #1801).
    const dotKeywords = extractDotTokenKeywords(
      `${document.title} ${document.body} ${document.keywords}`,
      document.keywords,
    );
    const mergedKeywords = dotKeywords
      ? document.keywords.trim()
        ? `${document.keywords.trim()} ${dotKeywords}`
        : dotKeywords
      : document.keywords;
    rows.push({
      ...document,
      title: clampSearchText(document.title, SEARCH_SOURCE_LIMITS.title),
      body: clampSearchText(document.body, SEARCH_SOURCE_LIMITS.body),
      keywords: clampSearchText(mergedKeywords, SEARCH_SOURCE_LIMITS.keywords),
    });
    if (document.type !== 'file' && document.linkedFileIds && document.linkedFileIds.length > 0) {
      for (const fileId of document.linkedFileIds) linkedFileIdsToSync.add(fileId);
    }
    if (document.confidential || document.aiExcluded) {
      if (document.type === 'message' && document.conversationId) {
        confidentialConversations.add(document.conversationId);
      } else {
        addDelete(document.type, document.id);
      }
      continue;
    }
    const attachmentFileIds = document.attachmentFileIds ?? [];
    const skipEmptyBulkMessage =
      document.type === 'message' &&
      attachmentFileIds.length === 0 &&
      embedPriority === SEARCH_EMBED_PRIORITY.backfill;
    if (ATTACHMENT_BEARING_TYPES.has(document.type) && !skipEmptyBulkMessage) {
      staleAttachmentChecks.push({
        sourceType: document.type,
        sourceId: document.id,
        activeFileIds: attachmentFileIds,
      });
    }
    if (document.type === 'message') {
      if (attachmentFileIds.length > 0) {
        sourcesToEnqueue.push({ sourceType: 'message', sourceId: document.id });
      }
      if (scheduleChatBackfill && document.conversationId) {
        activeConversations.add(document.conversationId);
      }
    } else {
      sourcesToEnqueue.push({ sourceType: document.type, sourceId: document.id });
    }
  }

  return {
    rows,
    tombstones,
    deleteByType,
    deletedOrConfMsgIds,
    confidentialConversations,
    activeConversations,
    linkedFileIdsToSync,
    staleAttachmentChecks,
    sourcesToEnqueue,
  };
}

/** Минимальные зависимости пост-применения чанков и очереди векторизации после `SearchIndexRepository.apply`. */
export interface SearchApplyPostDeps {
  repository: { remove(type: SearchSourceType, id: string, sourceUpdatedAt: Date): Promise<void> };
  chunksRepo?: {
    deleteStaleAttachmentChunksBatch?(
      entries: readonly {
        sourceType: SearchSourceType;
        sourceId: string;
        activeFileIds: readonly string[];
      }[],
    ): Promise<number>;
    deleteStaleAttachmentChunks(
      sourceType: SearchSourceType,
      sourceId: string,
      activeFileIds: readonly string[],
    ): Promise<number>;
    deleteBySources?(type: SearchSourceType, ids: readonly string[]): Promise<number>;
    deleteBySource(type: SearchSourceType, id: string): Promise<number>;
    deleteMessageTextByMessageIds(ids: readonly string[]): Promise<number>;
    deleteByConversation(conversationId: string): Promise<number>;
  };
  embedQueue?: {
    enqueueSourcesBulk?(
      items: readonly { sourceType: SearchSourceType; sourceId: string }[],
      priority: number,
    ): Promise<number>;
    enqueueSource(type: SearchSourceType, id: string, priority: number): Promise<boolean>;
    enqueueChatConversationBackfill(conversationId: string, priority: number): Promise<boolean>;
  };
}

/** Синхронизирует `search_chunks`, tombstones и очередь `search-embed` после записи пачки в `search_documents`. */
export async function applySearchChunkSideEffects(
  batch: PartitionedSearchApplyBatch,
  deps: SearchApplyPostDeps,
  embedPriority: number,
  tombstoneConcurrency: number,
  deferredConversations?: { confidential: Set<string>; active: Set<string> },
): Promise<void> {
  if (batch.staleAttachmentChecks.length > 0 && deps.chunksRepo) {
    if (typeof deps.chunksRepo.deleteStaleAttachmentChunksBatch === 'function') {
      await deps.chunksRepo.deleteStaleAttachmentChunksBatch(batch.staleAttachmentChecks);
    } else {
      for (const item of batch.staleAttachmentChecks) {
        await deps.chunksRepo.deleteStaleAttachmentChunks(
          item.sourceType,
          item.sourceId,
          item.activeFileIds,
        );
      }
    }
  }
  if (batch.sourcesToEnqueue.length > 0 && deps.embedQueue) {
    if (typeof deps.embedQueue.enqueueSourcesBulk === 'function') {
      await deps.embedQueue.enqueueSourcesBulk(batch.sourcesToEnqueue, embedPriority);
    } else {
      for (const item of batch.sourcesToEnqueue) {
        await deps.embedQueue.enqueueSource(item.sourceType, item.sourceId, embedPriority);
      }
    }
  }
  for (let i = 0; i < batch.tombstones.length; i += tombstoneConcurrency) {
    await Promise.all(
      batch.tombstones
        .slice(i, i + tombstoneConcurrency)
        .map((t) => deps.repository.remove(t.type, t.id, t.sourceUpdatedAt)),
    );
  }
  for (const [type, ids] of batch.deleteByType) {
    if (deps.chunksRepo?.deleteBySources) {
      await deps.chunksRepo.deleteBySources(type, ids);
    } else if (deps.chunksRepo) {
      for (const id of ids) await deps.chunksRepo.deleteBySource(type, id);
    }
  }
  if (batch.deletedOrConfMsgIds.length > 0) {
    await deps.chunksRepo?.deleteMessageTextByMessageIds(batch.deletedOrConfMsgIds);
  }
  if (deferredConversations) {
    for (const id of batch.confidentialConversations) deferredConversations.confidential.add(id);
    for (const id of batch.activeConversations) deferredConversations.active.add(id);
    return;
  }
  for (const conversationId of batch.confidentialConversations) {
    await deps.chunksRepo?.deleteByConversation(conversationId);
  }
  for (const conversationId of batch.activeConversations) {
    if (!batch.confidentialConversations.has(conversationId)) {
      await deps.embedQueue?.enqueueChatConversationBackfill(conversationId, embedPriority);
    }
  }
}

/** Выполняет однократный снос/бэкфилл для накопленных бесед после потокового обхода (#1709). */
export async function flushDeferredConversations(
  deferred: { confidential: ReadonlySet<string>; active: ReadonlySet<string> },
  deps: Pick<SearchApplyPostDeps, 'chunksRepo' | 'embedQueue'>,
  embedPriority: number,
): Promise<void> {
  for (const conversationId of deferred.confidential) {
    await deps.chunksRepo?.deleteByConversation(conversationId);
  }
  for (const conversationId of deferred.active) {
    if (!deferred.confidential.has(conversationId)) {
      await deps.embedQueue?.enqueueChatConversationBackfill(conversationId, embedPriority);
    }
  }
}

/** Чанками доиндексирует привязанные `file`-документы родительских сущностей (#1833). */
export async function syncLinkedFileDocuments(
  fileIds: ReadonlySet<string>,
  fileProvider:
    { load(ids: readonly string[]): Promise<SearchSourceDocument[]> } | null | undefined,
  batchSize: number,
  applyFileDocs: (docs: readonly SearchSourceDocument[]) => Promise<void>,
): Promise<void> {
  if (!fileProvider || fileIds.size === 0) return;
  const linkedIds = [...fileIds];
  for (let offset = 0; offset < linkedIds.length; offset += batchSize) {
    await applyFileDocs(await fileProvider.load(linkedIds.slice(offset, offset + batchSize)));
  }
}

/** Выполняет постраничный обход провайдера с опциональной постановкой чатов в `search-embed` (#1861). */
export async function runSearchSourceScan(params: {
  type: SearchSourceType;
  enqueueEmbed: boolean;
  scanPage: (
    cursor: SearchScanCursor | null,
    limit: number,
  ) => Promise<{ rows: SearchSourceDocument[]; next: SearchScanCursor | null }>;
  applyPage: (rows: readonly SearchSourceDocument[]) => Promise<void>;
  enqueueChatBackfill?: (conversationId: string) => Promise<unknown>;
}): Promise<number> {
  let cursor: SearchScanCursor | null = null;
  let processed = 0;
  const chatConversations = new Set<string>();
  do {
    const page = await params.scanPage(cursor, 500);
    if (params.type === 'message' && params.enqueueEmbed) {
      for (const doc of page.rows) {
        if (!('deleted' in doc) && !doc.confidential && !doc.aiExcluded && doc.conversationId) {
          chatConversations.add(doc.conversationId);
        }
      }
    }
    await params.applyPage(page.rows);
    processed += page.rows.length;
    cursor = page.next;
    if (page.rows.length === 0) break;
  } while (cursor !== null);
  if (params.enqueueEmbed && params.enqueueChatBackfill) {
    for (const conversationId of chatConversations) {
      await params.enqueueChatBackfill(conversationId);
    }
  }
  return processed;
}
