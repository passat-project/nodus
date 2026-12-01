import { memo, useState } from 'react';

import { useAuthStore } from '../auth-store.js';
import { ChannelFeed, channelFeedScope, isFeedRoot } from './channel-feed.js';
import { FeedSkeleton } from './conversation-open.js';
import { useFeedPositionGate } from './feed-position.js';
import { feedPositionFor } from './feed-position-store.js';

interface ThreadFeedProps {
  conversationId: string;
  onOpenThread: (rootId: string) => void;
  /** Тумблер полосы «Обсудить» (#1021): повторный клик закрывает окно треда. */
  onCloseThread: () => void;
  /** Открытый сейчас тред канала — состояние полосы у его поста. */
  openThreadId: string | null;
  /** Доменный гейт публикации поверх матрицы беседы: канал проекта —
   *  объявление, пишут только руководство и `project.channel.post` (Р8 #52);
   *  треды при этом открыты всем участникам. */
  canPost?: boolean;
}

/**
 * Лента канала: гейт места чтения → тело (`ChannelFeed`, channel-feed.tsx).
 *
 * После перезапуска (#1135) запомненное место старее кэша — история
 * дотягивается страницами ДО монтажа ленты (скелетон), иначе тело ленты
 * монтировалось бы с пустым контентом, и штатный прыжок примитива «в конец»
 * пришёлся бы позже восстановления места.
 *
 * Гейт живёт ровно одно открытие беседы: снимок запомненного места и
 * состояние дотягивания (потолки, отказ) снимаются на монтировании.
 * Мессенджер меняет беседу БЕЗ ремаунта («карточка мессенджера подменяет
 * верхнюю», chat-workspace.tsx), поэтому ключ по беседе стоит здесь, а не в
 * хозяине: переход канал → канал без него приносил во второй канал место
 * первого (seq у каждой ленты свои), а по исчерпании дотягивания стирал
 * настоящее место второго.
 */
export const ThreadFeed = memo(function ThreadFeed(props: ThreadFeedProps) {
  return <ChannelFeedGate key={props.conversationId} {...props} />;
});

function ChannelFeedGate({
  conversationId,
  onOpenThread,
  onCloseThread,
  openThreadId,
  canPost,
}: ThreadFeedProps) {
  const userId = useAuthStore((s) => s.user?.id);
  const scope = channelFeedScope(conversationId);
  const [saved] = useState(() => feedPositionFor(userId, scope));
  const position = useFeedPositionGate({
    conversationId,
    scope,
    userId,
    position: saved,
    isRow: isFeedRoot,
  });
  return position === undefined ? (
    <FeedSkeleton />
  ) : (
    <ChannelFeed
      conversationId={conversationId}
      position={position}
      onOpenThread={onOpenThread}
      onCloseThread={onCloseThread}
      openThreadId={openThreadId}
      canPost={canPost}
    />
  );
}
