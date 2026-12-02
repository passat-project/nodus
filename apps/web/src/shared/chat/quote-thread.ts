import type { ChatMessage } from '@nodus/contracts';

import { useChatDrafts } from './chat-drafts.js';

/**
 * Цитата в канале (#1139): корневой пост не отвечает цитатой — ответ живёт
 * в треде поста (#1027). Поэтому цитата фрагмента кладётся не в ленту
 * канала, а в черновик окна треда: корень — `threadRootId` ответа, а у поста
 * ленты — он сам. Возвращаем адрес, чтобы вызывающий открыл окно и сфокусировал
 * композер.
 */
export function quoteIntoThreadScope(
  message: ChatMessage,
  fragment: string,
): { threadRootId: string; scope: string } {
  const threadRootId = message.threadRootId ?? message.id;
  const scope = `thread:${threadRootId}`;
  // Снапшот цитаты строим от корня треда: `inThread` в черновике тоже должен
  // указывать на тред, иначе переход по цитате откроет ленту канала.
  useChatDrafts.getState().setReply(scope, { ...message, threadRootId }, fragment);
  return { threadRootId, scope };
}
