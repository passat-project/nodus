import type { SearchSourceDocument } from '../../core/ports/search-source.port.js';
import type { SearchSourceRegistry } from '../../core/ports/search-source.registry.js';
import type { ChatEpisodeReader } from '../chat/chat-episode-reader.port.js';
import type { SearchChunksRepository } from './chunks/search-chunks.repository.js';
import {
  CHAT_EMBED_DEBOUNCE_MS,
  CHAT_EMBED_EDIT_DEBOUNCE_MS,
  SEARCH_EMBED_PRIORITY,
  type SearchEmbedQueue,
} from './chunks/search-embed.queue.js';

/** Режим пересборки эпизода/треда чата для события сообщения (#1269). */
export type ChatMessageEventKind = 'created' | 'edited' | 'deleted';

/** Зависимости обработки событий сообщений чата для индексатора поиска. */
export interface IndexMessageEventDeps {
  registry: SearchSourceRegistry;
  chunksRepo?: SearchChunksRepository;
  embedQueue?: SearchEmbedQueue;
  chatReader?: ChatEpisodeReader;
  applyDocs: (
    documents: readonly SearchSourceDocument[],
    embedPriority: number,
    opts?: { scheduleChatBackfill?: boolean },
  ) => Promise<void>;
}

/**
 * Обрабатывает событие сообщения чата (`MESSAGE_SENT`, `MESSAGE_EDITED`, `MESSAGE_DELETED`,
 * `POLL_EDITED`, `VOICE_TRANSCRIBED`) с раздельной стратегией для FTS, вложений и эпизодов (#1269).
 */
export async function indexSearchMessageEvent(
  deps: IndexMessageEventDeps,
  messageId: string,
  kind: ChatMessageEventKind,
  hint?: { conversationId?: string | null; threadRootId?: string | null },
): Promise<void> {
  const provider = deps.registry.get('message');
  const docs = provider ? await provider.load([messageId]) : [];
  const doc = docs[0];
  // Применяем проекцию FTS и вложений без постановки conversation-backfill.
  await deps.applyDocs(docs, SEARCH_EMBED_PRIORITY.fresh, { scheduleChatBackfill: false });

  // Если `doc` — tombstone или `confidential`, его чанки уже синхронно удалены внутри `applyDocs`.
  const alreadyPurgedInApply = Boolean(doc && ('deleted' in doc || doc.confidential));
  if (!alreadyPurgedInApply) {
    if (kind === 'deleted') {
      await deps.chunksRepo?.deleteMessageTextByMessageIds([messageId]);
    } else if (kind === 'edited') {
      if (deps.chunksRepo?.deleteEditedMessageTextById) {
        await deps.chunksRepo.deleteEditedMessageTextById(messageId);
      } else {
        await deps.chunksRepo?.deleteMessageTextByMessageIds([messageId]);
      }
    }
  }
  // Если сообщение принадлежит конфиденциальной беседе — эпизод не ставим (ADR-0050).
  if (doc && !('deleted' in doc) && doc.confidential) return;
  if (!deps.embedQueue) return;

  const target = deps.chatReader ? await deps.chatReader.resolveMessageTargets(messageId) : null;
  if (target?.confidential) return;
  const conversationId =
    target?.conversationId ??
    (doc && !('deleted' in doc) ? doc.conversationId : null) ??
    hint?.conversationId ??
    null;
  if (!conversationId) return;

  const threadRootId =
    target !== null
      ? target.threadRootId
      : doc && !('deleted' in doc) && typeof doc.payload['threadRootId'] === 'string'
        ? doc.payload['threadRootId']
        : (hint?.threadRootId ?? null);

  const delayMs = kind === 'created' ? CHAT_EMBED_DEBOUNCE_MS : CHAT_EMBED_EDIT_DEBOUNCE_MS;

  if (threadRootId) {
    await deps.embedQueue.enqueueChatEpisode({
      conversationId,
      threadRootId,
      ...(kind !== 'created' ? { pivotMessageId: messageId } : {}),
      delayMs,
    });
    return;
  }

  // Основная лента: для нового сообщения — хвост беседы, для правки/удаления — локальное окно.
  await deps.embedQueue.enqueueChatEpisode({
    conversationId,
    threadRootId: null,
    ...(kind !== 'created' ? { pivotMessageId: messageId } : {}),
    delayMs,
  });
  if (kind !== 'created' && target?.hasThreadReplies) {
    await deps.embedQueue.enqueueChatEpisode({
      conversationId,
      threadRootId: messageId,
      pivotMessageId: messageId,
      delayMs,
    });
  }
}
