import { useQueryClient } from '@tanstack/react-query';

import { cachedConversation } from '../../../shared/chat/chat-queries.js';
import { chatConversationUrl } from '../../../shared/chat/messenger-nav.js';
import { VoiceMiniPlayer } from '../../../shared/chat/voice/voice-mini-player.js';
import { useVoicePlayerStore } from '../../../shared/chat/voice/voice-player-store.js';
import { useActiveTabLocation } from '../../../shared/lib/active-tab-router.js';
import { openConversationFromPush } from '../../../shared/lib/tab-bridge.js';
import { parseCardStack } from '../card-stack.js';

/**
 * Глобальный компактный мини-плеер фонового голосового сообщения в десктопе (В1 / Р5 #1992):
 * по вердикту владельца голосовое продолжает играть при переключении вкладки, а плеер
 * показывается в шапке мягкой рамы, когда активная вкладка находится НЕ на `/chat*`
 * и верхняя карточка стека — не `messenger`. Клик по автору открывает нужную беседу
 * через `openConversationFromPush` (В2, без создания лишних вкладок).
 */
export function GlobalVoiceMiniPlayer() {
  const active = useVoicePlayerStore((s) => s.active);
  const location = useActiveTabLocation();
  const queryClient = useQueryClient();

  if (!active) return null;
  if (location.pathname.startsWith('/chat')) return null;

  const stack = parseCardStack(location.search.cards, location.search.occ);
  const topCard = stack[stack.length - 1];
  if (topCard?.kind === 'messenger') return null;

  const handleJump = (conversationId: string, messageId: string, threadRootId: string | null) => {
    const conversation = cachedConversation(queryClient, conversationId);
    const url = chatConversationUrl(conversationId, {
      type: conversation?.type,
      threadRootId,
    });
    openConversationFromPush({ conversationId, url, threadRootId, messageId });
  };

  return (
    <div
      data-global-voice-player=""
      className="pointer-events-auto absolute inset-x-0 top-14 z-[65]"
    >
      <VoiceMiniPlayer
        className="static border-t border-border/60 shadow-sm"
        onJumpOutside={handleJump}
        jumpHandledOutside
      />
    </div>
  );
}
