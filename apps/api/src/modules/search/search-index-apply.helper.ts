import type { SearchSourceType } from '@nodus/contracts';

import {
  SEARCH_SOURCE_LIMITS,
  type SearchSourceDocument,
  type SearchSourceRow,
} from '../../core/ports/search-source.port.js';
import { SEARCH_EMBED_PRIORITY } from './chunks/search-embed.queue.js';
import { clampSearchText } from './search-text.js';

/** Типы сущностей, способных нести файловые вложения в `search_chunks` (письма, сообщения, БЗ, задачи). */
const ATTACHMENT_BEARING_TYPES = new Set<SearchSourceType>([
  'letter',
  'message',
  'kb_page',
  'task',
]);

/** Результат классификации пачки документов перед записью в `search_documents` и `search_chunks`. */
export interface PartitionedSearchApplyBatch {
  rows: SearchSourceRow[];
  tombstones: Array<{ type: SearchSourceType; id: string; sourceUpdatedAt: Date }>;
  deleteByType: Map<SearchSourceType, string[]>;
  deletedOrConfMsgIds: string[];
  confidentialConversations: Set<string>;
  activeConversations: Set<string>;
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
    rows.push({
      ...document,
      title: clampSearchText(document.title, SEARCH_SOURCE_LIMITS.title),
      body: clampSearchText(document.body, SEARCH_SOURCE_LIMITS.body),
      keywords: clampSearchText(document.keywords, SEARCH_SOURCE_LIMITS.title),
    });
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
    staleAttachmentChecks,
    sourcesToEnqueue,
  };
}
