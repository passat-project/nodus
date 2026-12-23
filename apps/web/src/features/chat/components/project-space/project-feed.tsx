import { ArrowDownIcon, ArrowUpIcon, Zap } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { NO_PROJECT_SPACE_ID, ui, type ProjectFeedCard } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { CountBadge } from '@nodus/ui/components/count-badge';
import { MESSAGE_SCROLLER_BUTTON_SURFACE_CLASS } from '@nodus/ui/components/message-scroller';
import { cn } from '@nodus/ui/lib/utils';

import { useFlashStore } from '../../../../shared/chat/jump-store.js';
import { useProjectFeed } from '../../../../shared/chat/project-space-queries.js';
import { hasAnyUnread } from '../../../../shared/chat/priority-count-badge.js';
import { useFeedViewportRead } from '../../../../shared/chat/use-viewport-read.js';
import { ProjectFeedCardView } from './project-feed-card.js';
import { ProjectFeedEmpty } from './project-feed-empty.js';
import { pickNearestUnreadCard, type UnreadFeedDirection } from './project-feed-nav.helper.js';
import { useProjectFeedScroll } from './use-project-feed-scroll.js';

/** Порог открутки от дна «Ленты» проекта, после которого появляется стрелка «К последним» (px). */
const SCROLL_BOTTOM_THRESHOLD_PX = 200;

/**
 * Общая «Лента» проекта и пространства «Другие задачи и письма» (#456, #1510, #1511, #1761):
 * - честная хронология активности снизу вверх (`ASC`), **без поля ввода**;
 * - удержание дна ленты и нижней кромки кликнутой карточки при открытии панели `ОБСУЖДЕНИЕ`
 *   (`useProjectFeedScroll` + `[overflow-anchor:none]`);
 * - автопрочтение постов Канала (`channel_post` с `rootSeq`) через `useFeedViewportRead`.
 */
export function ProjectFeed({
  projectId,
  channelConversationId,
  activeCardId,
  showWallpaper = true,
  onToggleDiscussion,
  onOpenDiscussion,
  onSwitchTab,
}: {
  projectId: string;
  channelConversationId: string | null;
  activeCardId: string | null;
  /** Отключается внутри `MessengerBody`, где обои уже лежат на общем правом контейнере (#1613). */
  showWallpaper?: boolean;
  onToggleDiscussion: (card: ProjectFeedCard) => void;
  onOpenDiscussion: (card: ProjectFeedCard) => void;
  onSwitchTab: (tab: 'channel' | 'general') => void;
}) {
  const isVirtual = projectId === NO_PROJECT_SPACE_ID;
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const feedQuery = useProjectFeed(projectId);
  const pagesCount = feedQuery.data?.pages.length ?? 0;

  const cards = useMemo(() => {
    const pages = feedQuery.data?.pages ?? [];
    const flat = [...pages].reverse().flatMap((page) => page.items);
    const seen = new Set<string>();
    return flat.filter((item) => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
  }, [feedQuery.data]);

  const { beginLoadOlder, finishLoadOlderIfUnchanged, detachForJump, scrollToBottom } =
    useProjectFeedScroll({
      projectId,
      activeCardId,
      cardsLength: cards.length,
      isLoading: feedQuery.isLoading,
      pagesCount,
      viewportRef,
      contentRef,
    });

  // Автопрочтение полностью видимых постов Канала в «Ленте» (ADR-0038).
  const channelPostRows = useMemo(
    () =>
      cards
        .filter((c) => c.kind === 'channel_post' && typeof c.rootSeq === 'number')
        .map((c) => ({ id: c.rootMessageId ?? c.id, seq: c.rootSeq! })),
    [cards],
  );
  useFeedViewportRead(channelConversationId ?? '', viewportRef, channelPostRows, {
    enabled: Boolean(channelConversationId) && channelPostRows.length > 0,
  });

  const unreadCards = useMemo(
    () => cards.filter((c) => c.isMember && hasAnyUnread(c.unread)),
    [cards],
  );
  const urgentUnreadCount = useMemo(
    () => unreadCards.filter((c) => c.unread.urgent > 0).length,
    [unreadCards],
  );
  const importantUnreadCount = useMemo(
    () => unreadCards.filter((c) => c.unread.important > 0).length,
    [unreadCards],
  );
  const [direction, setDirection] = useState<UnreadFeedDirection>('up');
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  const syncDirection = useCallback(() => {
    const next = pickNearestUnreadCard(unreadCards, activeCardId, viewportRef.current);
    if (next) setDirection(next.direction);
  }, [activeCardId, unreadCards]);

  const syncScrollBottom = useCallback(() => {
    const vp = viewportRef.current;
    if (!vp) {
      setShowScrollBottom(false);
      return;
    }
    const distFromBottom = vp.scrollHeight - vp.scrollTop - vp.clientHeight;
    setShowScrollBottom(distFromBottom > SCROLL_BOTTOM_THRESHOLD_PX);
  }, []);

  useEffect(() => {
    if (unreadCards.length > 0) syncDirection();
    syncScrollBottom();
    const viewport = viewportRef.current;
    if (!viewport) return;
    let raf = 0;
    /** Общий троттлер пересчёта направления и видимости «К последним» на scroll и resize. */
    const scheduleSync = () => {
      if (raf !== 0) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        if (unreadCards.length > 0) syncDirection();
        syncScrollBottom();
      });
    };
    viewport.addEventListener('scroll', scheduleSync, { passive: true });
    // Отслеживаем ресайз окна, панели ОБСУЖДЕНИЕ и рост превью без события scroll.
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleSync) : null;
    ro?.observe(viewport);
    if (contentRef.current) ro?.observe(contentRef.current);
    return () => {
      viewport.removeEventListener('scroll', scheduleSync);
      ro?.disconnect();
      if (raf !== 0) window.cancelAnimationFrame(raf);
    };
  }, [cards.length, projectId, syncDirection, syncScrollBottom, unreadCards.length]);

  function handleLoadOlder() {
    beginLoadOlder();
    void feedQuery
      .fetchNextPage()
      .then((res) => finishLoadOlderIfUnchanged(res.isError ? 0 : res.data?.pages.length))
      .catch(() => finishLoadOlderIfUnchanged(0));
  }

  function jumpToUnread() {
    const target = pickNearestUnreadCard(unreadCards, activeCardId, viewportRef.current);
    if (!target) return;
    detachForJump(target.card.id);
    const el = viewportRef.current?.querySelector<HTMLElement>(
      `[data-feed-card-id="${CSS.escape(target.card.id)}"]`,
    );
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    useFlashStore.getState().flash(target.card.id);
    onOpenDiscussion(target.card);
  }

  if (feedQuery.isLoading) {
    return (
      <div
        className={cn(
          'flex h-full flex-col justify-end gap-3 p-4',
          showWallpaper && 'bg-chat-zone chat-wallpaper',
        )}
      >
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="h-24 w-full max-w-2xl animate-pulse rounded-xl bg-muted/40" />
        ))}
      </div>
    );
  }

  if (cards.length === 0) {
    return (
      <ProjectFeedEmpty
        isVirtual={isVirtual}
        showWallpaper={showWallpaper}
        onSwitchTab={onSwitchTab}
      />
    );
  }

  const badgeCount =
    urgentUnreadCount > 0
      ? urgentUnreadCount
      : importantUnreadCount > 0
        ? importantUnreadCount
        : unreadCards.length;
  const badgeTone =
    urgentUnreadCount > 0 ? 'primary' : importantUnreadCount > 0 ? 'danger' : 'muted';

  return (
    <div
      className={cn(
        '@container relative flex h-full min-h-0 flex-1 flex-col',
        showWallpaper && 'bg-chat-zone chat-wallpaper',
      )}
    >
      <div
        ref={viewportRef}
        className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto [overflow-anchor:none] py-4 pr-4 pl-4 @[480px]:pr-16"
      >
        <div ref={contentRef} className="mt-auto flex flex-col gap-3">
          {feedQuery.hasNextPage ? (
            <div className="flex justify-center pb-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={feedQuery.isFetchingNextPage}
                onClick={handleLoadOlder}
              >
                {ui.chat.projectSpace.feedLoadOlder}
              </Button>
            </div>
          ) : null}
          {cards.map((card) => (
            <ProjectFeedCardView
              key={card.id}
              card={card}
              open={activeCardId === card.id}
              onToggleDiscussion={onToggleDiscussion}
            />
          ))}
        </div>
      </div>

      {unreadCards.length > 0 ? (
        <Button
          type="button"
          variant="secondary"
          size="icon-lg"
          data-slot="message-scroller-button"
          data-mode={urgentUnreadCount > 0 ? 'urgent-feed' : 'unread-feed'}
          data-direction={direction}
          aria-label={
            urgentUnreadCount > 0
              ? ui.chat.projectSpace.urgentUnreadHint
              : ui.chat.projectSpace.feedScrollToUnread
          }
          title={
            urgentUnreadCount > 0
              ? ui.chat.projectSpace.urgentUnreadHint
              : ui.chat.projectSpace.feedScrollToUnread
          }
          onClick={jumpToUnread}
          className={cn(MESSAGE_SCROLLER_BUTTON_SURFACE_CLASS, 'bottom-4')}
        >
          {urgentUnreadCount > 0 ? (
            <Zap
              className="size-[22px] text-primary"
              fill="currentColor"
              strokeWidth={0}
              aria-hidden
            />
          ) : direction === 'up' ? (
            <ArrowUpIcon />
          ) : (
            <ArrowDownIcon />
          )}
          <span
            data-slot="feed-unread-badge"
            className="absolute top-0 left-1/2 z-10 -translate-x-1/2 -translate-y-1/2"
          >
            <CountBadge count={badgeCount} size="md" tone={badgeTone} />
          </span>
          <span className="sr-only">
            {urgentUnreadCount > 0
              ? ui.chat.projectSpace.urgentUnreadHint
              : ui.chat.projectSpace.feedScrollToUnread}
          </span>
        </Button>
      ) : showScrollBottom ? (
        <Button
          type="button"
          variant="secondary"
          size="icon-lg"
          data-slot="message-scroller-button"
          data-mode="scroll-bottom"
          data-direction="down"
          aria-label={ui.chat.projectSpace.feedScrollToBottom}
          title={ui.chat.projectSpace.feedScrollToBottom}
          onClick={scrollToBottom}
          className={cn(MESSAGE_SCROLLER_BUTTON_SURFACE_CLASS, 'bottom-4')}
        >
          <ArrowDownIcon />
          <span className="sr-only">{ui.chat.projectSpace.feedScrollToBottom}</span>
        </Button>
      ) : null}
    </div>
  );
}
