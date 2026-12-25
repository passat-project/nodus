import { useAuthStore } from '../auth-store.js';
import { buildTypingLabel } from './typing-label.js';
import { typingKey, useTypingStore } from '../socket/typing-store.js';
import { useConversations } from './chat-queries.js';

/** «печатает в обсуждении…» — по typing-записи ТРЕДА (ключ conv:root). */
export function useThreadTyping(conversationId: string, threadRootId: string): string | null {
  const meId = useAuthStore((s) => s.user?.id);
  const typing = useTypingStore((s) => s.entries[typingKey(conversationId, threadRootId)]);
  const { data } = useConversations();
  const conversation = data?.items.find((c) => c.id === conversationId);
  return buildTypingLabel(typing, {
    conversation: conversation ?? { type: 'group', membersPreview: [] },
    meId,
    thread: true,
  });
}
