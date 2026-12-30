import { AtSign, CheckCheck, Heart } from 'lucide-react';
import { useCallback, useMemo, useRef, type RefObject } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  ui,
  type ConversationUnreadAnchors,
  type UnreadMentionAnchor,
  type UnreadReactionAnchor,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@nodus/ui/components/context-menu';
import { CountBadge } from '@nodus/ui/components/count-badge';
import {
  MESSAGE_SCROLLER_BUTTON_SURFACE_CLASS,
  useMessageScrollerScrollable,
} from '@nodus/ui/components/message-scroller';
import { cn } from '@nodus/ui/lib/utils';

import { chatKeys } from './chat-keys.js';
import { cachedConversation } from './chat-queries.js';
import { useJumpStore } from './jump-store.js';
import {
  useMarkMentionsRead,
  useMarkReactionsRead,
  useUnreadAnchors,
} from './unread-anchors-api.js';
import { useReactionReadTracker } from './use-reaction-read-tracker.js';

/** Одиночная круглая кнопка-якорь (`@` или `♥`) со счётчиком сверху и ПКМ-меню сброса (#1845). */
function AnchorCircleButton({
  slot,
  count,
  badgeTone,
  title,
  markAllLabel,
  onClick,
  onMarkAllRead,
  icon,
}: {
  slot: 'unread-mentions-button' | 'unread-reactions-button';
  count: number;
  badgeTone: 'danger' | 'muted' | 'bubble' | 'primary';
  title: string;
  markAllLabel: string;
  onClick: () => void;
  onMarkAllRead: () => void;
  icon: React.ReactNode;
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <Button
          type="button"
          variant="secondary"
          size="icon-lg"
          data-slot={slot}
          title={title}
          aria-label={title}
          onClick={onClick}
          className={cn(
            MESSAGE_SCROLLER_BUTTON_SURFACE_CLASS,
            'pointer-events-auto relative inset-e-auto',
          )}
        >
          {icon}
          <span
            data-slot={`${slot}-badge`}
            className="absolute left-1/2 top-0 z-10 -translate-x-1/2 -translate-y-1/2"
          >
            <CountBadge count={count} size="md" tone={badgeTone} />
          </span>
        </Button>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-auto min-w-56">
        <ContextMenuItem onSelect={onMarkAllRead} className="gap-2">
          <CheckCheck className="size-4 text-muted-foreground" strokeWidth={1.75} />
          <span>{markAllLabel}</span>
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/**
 * Стопка дополнительных кнопок-якорей справа внизу ленты над основной стрелкой `↓`
 * (модель Telegram Desktop `CornerButtons`: сверху `♥`, ниже `@`, внизу `↓`, #1845).
 * Появляются даже у самого низа ленты, если есть непрочитанные упоминания или реакции;
 * автоматически сдвигаются вверх на высоту кнопки `↓`, когда она видима.
 */
export function FeedCornerAnchors({
  conversationId,
  threadRootId = null,
  viewportRef,
  fallbackReactionsCount = 0,
  fallbackMentionsCount = 0,
  downButtonAlwaysVisible = false,
  readOnly = false,
  onOpenThread,
}: {
  conversationId: string;
  /** Если задан — режим окна треда (показывает и сбрасывает якоря этого треда). */
  threadRootId?: string | null;
  viewportRef: RefObject<HTMLElement | null>;
  /** Начальный счётчик непросмотренных реакций из `ConversationListItem` (до ответа `unread-anchors`). */
  fallbackReactionsCount?: number;
  /** Начальный счётчик непрочитанных упоминаний из `ConversationListItem`. */
  fallbackMentionsCount?: number;
  /** Основная кнопка `↓` показана принудительно (режим `unread-thread` в канале). */
  downButtonAlwaysVisible?: boolean;
  readOnly?: boolean;
  /** Открыть панель треда канала, если целевой якорь находится внутри обсуждения. */
  onOpenThread?: (rootId: string) => void;
}) {
  const queryClient = useQueryClient();
  const scrollable = useMessageScrollerScrollable();
  const downVisible = downButtonAlwaysVisible || scrollable.end;

  // Не дёргаем GET /unread-anchors при открытии каждой пустой беседы (perf #1845):
  // включаем запрос только когда известны реакции/упоминания, кэш уже непуст или беседа не в списке.
  const cachedConv = cachedConversation(queryClient, conversationId);
  const cachedAnchors = queryClient.getQueryData<ConversationUnreadAnchors>(
    chatKeys.unreadAnchors(conversationId),
  );
  const hasCachedAnchors =
    (cachedAnchors?.unreadReactionsCount ?? 0) > 0 || (cachedAnchors?.unreadMentionsCount ?? 0) > 0;
  const hasCachedConvAnchors =
    (cachedConv?.unreadReactionsCount ?? 0) > 0 || (cachedConv?.unreadMentionsCount ?? 0) > 0;
  const shouldFetchAnchors =
    !readOnly &&
    (fallbackReactionsCount > 0 ||
      fallbackMentionsCount > 0 ||
      hasCachedConvAnchors ||
      hasCachedAnchors ||
      cachedConv === undefined);

  const { data: anchors } = useUnreadAnchors(conversationId, shouldFetchAnchors);
  const markReactionsRead = useMarkReactionsRead(conversationId);
  const markMentionsRead = useMarkMentionsRead(conversationId);

  const scopedReactions = useMemo<UnreadReactionAnchor[]>(() => {
    const list = anchors?.reactions ?? [];
    if (!threadRootId) return list;
    return list.filter((item) => item.threadRootId === threadRootId);
  }, [anchors?.reactions, threadRootId]);

  const scopedMentions = useMemo<UnreadMentionAnchor[]>(() => {
    const list = anchors?.mentions ?? [];
    if (!threadRootId) return list;
    return list.filter((item) => item.threadRootId === threadRootId);
  }, [anchors?.mentions, threadRootId]);

  const reactionsCount = anchors
    ? scopedReactions.reduce((sum, item) => sum + item.count, 0)
    : threadRootId
      ? 0
      : fallbackReactionsCount;

  const mentionsCount = anchors ? scopedMentions.length : threadRootId ? 0 : fallbackMentionsCount;

  const handleSeenReactions = useCallback(
    (messageIds: string[]) => {
      if (readOnly || messageIds.length === 0) return;
      // Передаём threadRootId, чтобы сброс в треде инвалидировал threadStates (ThreadStrip без F5, #1845).
      return markReactionsRead.mutateAsync({
        messageIds,
        ...(threadRootId ? { threadRootId } : {}),
      });
    },
    [markReactionsRead, readOnly, threadRootId],
  );

  // Автогашение реакций при реальном просмотре сообщения в видимом viewport (#1845).
  useReactionReadTracker({
    viewportRef,
    anchors: scopedReactions,
    threadRootId,
    enabled: !readOnly && scopedReactions.length > 0,
    onSeen: handleSeenReactions,
  });

  const handleJumpReaction = useCallback(() => {
    const next = scopedReactions[0];
    if (!next) return;
    if (next.threadRootId && !threadRootId) {
      onOpenThread?.(next.threadRootId);
      useJumpStore.getState().request(conversationId, next.messageId, next.threadRootId);
    } else {
      useJumpStore.getState().request(conversationId, next.messageId, threadRootId);
    }
    // Помечаем просмотренными реакции целевого сообщения сразу при переходе (защита от tdesktop#31421),
    // пробрасывая threadRootId для синхронного гашения сердечка на посте канала (ThreadStrip).
    const targetThreadRootId = next.threadRootId ?? threadRootId;
    markReactionsRead.mutate({
      messageIds: [next.messageId],
      ...(targetThreadRootId ? { threadRootId: targetThreadRootId } : {}),
    });
  }, [conversationId, markReactionsRead, onOpenThread, scopedReactions, threadRootId]);

  const lastJumpedMentionIdRef = useRef<string | null>(null);

  const handleJumpMention = useCallback(() => {
    if (scopedMentions.length === 0) return;
    // Если предыдущий клик уже привёл к `scopedMentions[0]`, а квитанция `POST /read` ещё
    // не дошла за 500мс — следующий клик сразу идёт к следующему якорю в очереди.
    const prevIdx = lastJumpedMentionIdRef.current
      ? scopedMentions.findIndex((item) => item.messageId === lastJumpedMentionIdRef.current)
      : -1;
    const next = scopedMentions[(prevIdx + 1) % scopedMentions.length] ?? scopedMentions[0];
    if (!next) return;
    lastJumpedMentionIdRef.current = next.messageId;
    if (next.threadRootId && !threadRootId) {
      onOpenThread?.(next.threadRootId);
      useJumpStore.getState().request(conversationId, next.messageId, next.threadRootId);
    } else {
      useJumpStore.getState().request(conversationId, next.messageId, threadRootId);
    }
  }, [conversationId, onOpenThread, scopedMentions, threadRootId]);

  if (readOnly || (reactionsCount <= 0 && mentionsCount <= 0)) return null;

  return (
    <div
      data-slot="feed-corner-anchors"
      className={cn(
        'pointer-events-none absolute inset-e-4 z-20 flex flex-col items-center gap-[18px] transition-[bottom] duration-200 ease-out',
        // Когда внизу видна основная стрелка `↓` (`bottom-4` + `44px` + `18px` зазора под её бейдж),
        // стопка `@`/`♥` поднимается строго над ней с тем же симметричным ритмом `18px`.
        downVisible ? 'bottom-[calc(1rem+62px)]' : 'bottom-4',
      )}
    >
      {reactionsCount > 0 ? (
        <AnchorCircleButton
          slot="unread-reactions-button"
          count={reactionsCount}
          badgeTone="muted"
          title={ui.chat.anchors.scrollToUnreadReaction}
          markAllLabel={ui.chat.anchors.markAllReactionsRead}
          onClick={handleJumpReaction}
          onMarkAllRead={() =>
            markReactionsRead.mutate({
              all: true,
              ...(threadRootId ? { threadRootId } : {}),
            })
          }
          icon={
            <Heart
              className="size-[20px] text-danger"
              fill="currentColor"
              strokeWidth={0}
              aria-hidden
            />
          }
        />
      ) : null}
      {mentionsCount > 0 ? (
        <AnchorCircleButton
          slot="unread-mentions-button"
          count={mentionsCount}
          badgeTone="danger"
          title={ui.chat.anchors.scrollToUnreadMention}
          markAllLabel={ui.chat.anchors.markAllMentionsRead}
          onClick={handleJumpMention}
          onMarkAllRead={() => markMentionsRead.mutate(threadRootId ? { threadRootId } : {})}
          icon={<AtSign className="size-[20px] text-foreground" strokeWidth={2} aria-hidden />}
        />
      ) : null}
    </div>
  );
}
