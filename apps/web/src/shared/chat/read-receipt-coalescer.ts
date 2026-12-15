import type { QueryClient } from '@tanstack/react-query';
import type { ChatMessageReadPayload, ConversationListItem } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { cachedConversation } from './chat-queries.js';
import { patchConversationReadAt, readerRefFromCache } from './ws-apply-conversations.js';
import {
  hasCachedMessages,
  patchMessagesReadByBatch,
  type ReadReceiptBatchEntry,
} from './ws-apply-read-by.js';

/** Окно коалесцирования входящих чужих `chat.message_read` в массовых чатах (#1569). */
const DEFAULT_COALESCE_WINDOW_MS = 180;

export interface ForeignReadQueueItem {
  conversationId: string;
  payload: Pick<
    ChatMessageReadPayload,
    'conversationId' | 'userId' | 'upToSeq' | 'readAt' | 'threadRootId'
  >;
  reader: ConversationListItem['membersPreview'][number];
  isDirect: boolean;
  meId: string | null;
  onPatchList?: () => void;
}

interface PendingConversationBatch {
  isDirect: boolean;
  meId: string | null;
  entries: Map<string, ReadReceiptBatchEntry>;
  listPatch?: () => void;
}

export interface ReadReceiptCoalescer {
  enqueue: (item: ForeignReadQueueItem) => void;
  flush: () => void;
  dispose: () => void;
}

/**
 * Коалесер входящих чужих WS-квитанций `chat.message_read` (#1569):
 * в общем чате или канале на ~170 сотрудников после публикации новости десятки
 * квитанций прилетают подряд за секунду. Коалесер накапливает их по беседе за
 * короткое окно (~180 мс) и применяет за один проход `patchMessagesReadByBatch`
 * (один `setQueriesData` / ререндер ленты вместо десятков).
 */
export function createReadReceiptCoalescer(
  queryClient: QueryClient,
  windowMs = DEFAULT_COALESCE_WINDOW_MS,
): ReadReceiptCoalescer {
  const pending = new Map<string, PendingConversationBatch>();
  let timer: ReturnType<typeof setTimeout> | null = null;

  function flush(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (pending.size === 0) return;
    const snapshot = [...pending.entries()];
    pending.clear();
    for (const [conversationId, batch] of snapshot) {
      batch.listPatch?.();
      patchMessagesReadByBatch(
        queryClient,
        conversationId,
        [...batch.entries.values()],
        batch.meId,
        batch.isDirect,
      );
    }
  }

  return {
    enqueue(item: ForeignReadQueueItem): void {
      let batch = pending.get(item.conversationId);
      if (!batch) {
        batch = { isDirect: item.isDirect, meId: item.meId, entries: new Map() };
        pending.set(item.conversationId, batch);
      } else {
        batch.isDirect = item.isDirect;
        batch.meId = item.meId;
      }
      const key = `${item.payload.userId}:${item.payload.threadRootId ?? ''}`;
      const existing = batch.entries.get(key);
      if (!existing || item.payload.upToSeq >= existing.payload.upToSeq) {
        batch.entries.set(key, { payload: item.payload, reader: item.reader });
      }
      if (item.onPatchList) batch.listPatch = item.onPatchList;
      if (timer === null) {
        timer = setTimeout(flush, windowMs);
      }
    },

    flush,

    dispose(): void {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      pending.clear();
    },
  };
}

/**
 * Подготавливает чужое событие `chat.message_read` для коалесированного патча
 * ленты (#1569). Возвращает `null`, если читателя или кэша сообщений нет —
 * тогда вызывающий делает стандартную коалесцированную инвалидацию.
 */
export function prepareForeignReadEvent(
  queryClient: QueryClient,
  payload: Pick<
    ChatMessageReadPayload,
    'conversationId' | 'userId' | 'upToSeq' | 'readAt' | 'threadRootId'
  >,
): ForeignReadQueueItem | null {
  const meId = useAuthStore.getState().user?.id ?? null;
  const conversation = cachedConversation(queryClient, payload.conversationId);
  const isDirect = conversation?.type === 'direct';
  const patchList =
    payload.threadRootId == null
      ? () => patchConversationReadAt(queryClient, payload, meId)
      : undefined;
  const reader = readerRefFromCache(queryClient, payload.conversationId, payload.userId);
  if (!reader || !hasCachedMessages(queryClient, payload.conversationId)) {
    patchList?.();
    return null;
  }
  return {
    conversationId: payload.conversationId,
    payload,
    reader,
    isDirect,
    meId,
    onPatchList: patchList,
  };
}
