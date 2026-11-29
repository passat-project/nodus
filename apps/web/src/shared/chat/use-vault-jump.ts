import { ui } from '@nodus/contracts';

import { useChatHostNavigation } from './chat-host.js';
import { useJumpStore } from './jump-store.js';

/**
 * Переход из панели вложений к сообщению (#1093). Прыжок принимает только
 * открытое окно с этой лентой (`use-jump-responder.ts`): у ответа обсуждения
 * окно треда сначала надо открыть — как закрепы (`pin-bar.tsx`) и избранное
 * (`favorite-menu.tsx`); раньше переход к файлу из обсуждения молчал.
 * Работает и у удалённого поста: надгробие держит обсуждение (#163).
 */
export function useVaultJump(): (
  conversationId: string,
  messageId: string,
  threadRootId: string | null,
) => void {
  const nav = useChatHostNavigation();
  // conversationId — беседа-ОРИГИНАЛ элемента: в карточном режиме панели
  // («Избранное», #215) элементы несут чужие беседы, не id окна.
  return (conversationId, messageId, threadRootId) => {
    useJumpStore.getState().request(conversationId, messageId, threadRootId);
    if (threadRootId && nav) nav.openConversation(conversationId, threadRootId);
  };
}

/** Подпись элемента панели с отметкой «в обсуждении» (#1093): видно, что
 *  файл не из ленты, а из ответа в обсуждении поста. */
export function withThreadMark(meta: string, threadRootId: string | null): string {
  if (!threadRootId) return meta;
  return meta ? `${meta} · ${ui.chat.vaultInThread}` : ui.chat.vaultInThread;
}
