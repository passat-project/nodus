import { memo } from 'react';
import { MessageScrollerItem } from '@nodus/ui/components/message-scroller';
import type { ChatMessage } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { attachmentsLayout } from './attachments.js';
import { MessageMenu } from './message-menu.js';
import { stableMessageKey } from './message-key.js';
import { MessageRow } from './message-row.js';
import { PostCard } from './post-card.js';
import { stickerAttachmentOf } from './sticker-message.js';
import { SystemMessageRow } from './system-message-row.js';

/**
 * Строка поста ленты канала — анатомия одного поста вне потока ленты (I5,
 * #129): скролл-якорь примитива + селект-обёртка + контекстное меню (у
 * живых) + карточка поста или надгробие. Данные треда (счётчик ответов,
 * участники, «есть новые») — per-message, считает родитель по repliesByRoot
 * и передаёт готовыми (баг-вердикт 30.09: ответ на второй пост серии не
 * должен показывать счётчик первого).
 */
export const FeedPostRow = memo(function FeedPostRow({
  message,
  mine,
  atEnd,
  showName,
  replies,
  threadUnread,
  threadUnreadCount = 0,
  threadUnreadReactionsCount = 0,
  selectionActive,
  selected,
  onToggle,
  conversationId,
  scope,
  onOpenThread,
  onCloseThread,
  openThreadId,
  getSelectedMessages,
  canPin,
  style,
}: {
  message: ChatMessage;
  mine: boolean;
  /** «По обе стороны» (#151): своя серия прижимается вправо. */
  atEnd: boolean;
  showName: boolean;
  replies: ChatMessage[];
  threadUnread: boolean;
  /** Точное число непрочитанных ответов треда для общей полосы `ThreadStrip` (#1761). */
  threadUnreadCount?: number;
  /** Число непросмотренных реакций на мои сообщения внутри этого треда (#1845). */
  threadUnreadReactionsCount?: number;
  selectionActive: boolean;
  selected: boolean;
  onToggle: (shiftKey: boolean) => void;
  conversationId: string;
  scope: string;
  onOpenThread: (rootId: string) => void;
  /** Закрыть открытое окно треда (тумблер полосы «Обсудить», #1021). */
  onCloseThread: () => void;
  /** Какой тред канала сейчас открыт (для состояния полосы). */
  openThreadId: string | null;
  getSelectedMessages: () => ChatMessage[];
  /** Право закреплять/откреплять посты в ленте канала (#1711). */
  canPin?: boolean;
  style?: React.CSSProperties;
}) {
  if (message.kind === 'system') {
    return (
      <MessageScrollerItem messageId={message.id} style={style}>
        <SystemMessageRow message={message} />
      </MessageScrollerItem>
    );
  }
  const repliesCount = message.threadRepliesCount || replies.length;
  const participants = [...new Map(replies.map((r) => [r.author.id, r.author])).values()];
  const last = replies[replies.length - 1];
  const deleted = Boolean(message.deletedAt);
  const threadOpen = openThreadId === message.id;
  const toggleThread = () => (threadOpen ? onCloseThread() : onOpenThread(message.id));
  const layout = attachmentsLayout(message.attachments);
  const hasListAttachments =
    !deleted &&
    !message.poll &&
    !stickerAttachmentOf(message) &&
    layout.mode === 'list' &&
    layout.items.length > 0;

  return (
    <MessageScrollerItem messageId={message.id} style={style}>
      <div className={cn('flex w-full min-w-0', atEnd ? 'justify-end' : 'justify-start')}>
        {/* Потолок ширины поста задан прямо на flex-элементе MessageRow (#1295):
            процент внутри max-w-[min(100%,42rem)] на вложенном PostCard
            игнорировался при intrinsic-расчёте MessageRow, из-за чего при atEnd
            и ширине ленты > 42rem пост отрывался от правого края к центру.
            Для постов с файлами (#1649) здесь же задаётся min-w-[min(100%,18.75rem)],
            чтобы процент вычислялся от ширины ленты и не ломал узкие экраны. */}
        <MessageRow
          messageId={message.id}
          selectionKey={message.clientMessageId}
          enterKey={stableMessageKey(message)}
          selectable={selectionActive && !deleted}
          selected={selected}
          onToggle={onToggle}
          className={cn(
            'rt-post-row max-w-[min(100%,42rem)]',
            hasListAttachments && 'min-w-[min(100%,18.75rem)]',
          )}
        >
          {deleted ? (
            <PostCard
              message={message}
              mine={mine}
              atEnd={atEnd}
              showName={showName}
              repliesCount={repliesCount}
              participants={participants}
              lastReplyAt={last?.createdAt ?? null}
              threadUnread={threadUnread}
              threadUnreadCount={threadUnreadCount}
              threadUnreadReactionsCount={threadUnreadReactionsCount}
              reactionsHidden
              threadOpen={threadOpen}
              onToggleThread={toggleThread}
            />
          ) : (
            <MessageMenu
              message={message}
              mine={mine}
              conversationId={conversationId}
              scope={scope}
              replyMode="thread"
              onOpenThread={onOpenThread}
              messagesOfSelection={getSelectedMessages}
              canPin={canPin}
            >
              <PostCard
                message={message}
                mine={mine}
                atEnd={atEnd}
                showName={showName}
                repliesCount={repliesCount}
                participants={participants}
                lastReplyAt={last?.createdAt ?? null}
                threadUnread={threadUnread}
                threadUnreadCount={threadUnreadCount}
                threadUnreadReactionsCount={threadUnreadReactionsCount}
                reactionsHidden={selectionActive}
                threadOpen={threadOpen}
                onToggleThread={toggleThread}
              />
            </MessageMenu>
          )}
        </MessageRow>
      </div>
    </MessageScrollerItem>
  );
});
