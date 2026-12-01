import { memo, useState } from 'react';

import { useAuthStore } from '../auth-store.js';
import { ChannelFeed, isFeedRoot } from './channel-feed.js';
import { FeedSkeleton } from './conversation-open.js';
import { useFeedPositionGate } from './feed-position.js';
import { feedPositionFor } from './feed-position-store.js';

/**
 * Лента канала: гейт места чтения → тело (`ChannelFeed`, channel-feed.tsx).
 *
 * После перезапуска (#1135) запомненное место старее кэша — история
 * дотягивается страницами ДО монтажа ленты (скелетон), иначе тело ленты
 * монтировалось бы с пустым контентом, и штатный прыжок примитива «в конец»
 * пришёлсяся бы позже восстановления места.
 */
export const ThreadFeed = memo(function ThreadFeed({
  conversationId,
  onOpenThread,
  onCloseThread,
  openThreadId,
  canPost,
}: {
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
}) {
  const userId = useAuthStore((s) => s.user?.id);
  const scope = `feed:${conversationId}`;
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
      key={conversationId}
      conversationId={conversationId}
      position={position}
      onOpenThread={onOpenThread}
      onCloseThread={onCloseThread}
      openThreadId={openThreadId}
      canPost={canPost}
    />
  );
});
