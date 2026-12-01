import { useState, type ReactNode } from 'react';
import type { ConversationListItem } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { useFeedPositionGate } from './feed-position.js';
import { feedPositionFor } from './feed-position-store.js';
import { useJumpStore } from './jump-store.js';
import { decideOpenAnchor, type OpenAnchorDecision } from './open-anchor.js';

/**
 * Открытие беседы (#880, #1135): решение об якоре принимается ОДИН раз по
 * готовому списку бесед — прыжок > запомненное место чтения > первое
 * непрочитанное > низ (open-anchor.ts). Тело ленты монтируется только с
 * готовым якорем; запомненное место после перезапуска встречает гейт
 * (useFeedPositionGate): история дотягивается до места ДО монтажа ленты,
 * недостижимо — беседа открывается как без места.
 */

/** Scope памяти места чтения ленты беседы (тот же — у памяти высот окна). */
export const feedPositionScope = (conversationId: string): string =>
  `conversation:${conversationId}`;

/** Пустая зона чата на время гейта (Р.12: три серые полосы читались
 *  артефактом «ховеров» на холодном входе после перезагрузки). */
export function FeedSkeleton() {
  return <div className="flex min-h-0 flex-1" aria-hidden />;
}

export function ConversationOpen({
  conversationId,
  conversation,
  feed,
}: {
  conversationId: string;
  conversation: ConversationListItem | null;
  /** Тело ленты с решённым якорем. */
  feed: (open: OpenAnchorDecision) => ReactNode;
}) {
  const userId = useAuthStore((s) => s.user?.id);
  const [open] = useState(() =>
    decideOpenAnchor(conversationId, conversation, {
      jumpTarget: useJumpStore.getState().target,
      position: feedPositionFor(userId, feedPositionScope(conversationId)),
    }),
  );
  const position = useFeedPositionGate({
    conversationId,
    scope: feedPositionScope(conversationId),
    userId,
    position: open.position,
    isRow: () => true,
  });
  if (position === undefined) return <FeedSkeleton />;
  // Место недостижимо — якорь как без места (непрочитанные либо низ).
  const ready =
    !open.position || position
      ? { ...open, position }
      : { ...decideOpenAnchor(conversationId, conversation, { jumpTarget: null }), jump: null };
  return feed(ready);
}
