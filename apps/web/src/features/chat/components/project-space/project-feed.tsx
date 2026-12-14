import { ArrowDownIcon, ArrowUpIcon, Megaphone, MessageSquare, Zap } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { NO_PROJECT_SPACE_ID, ui, type ProjectFeedCard } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { CountBadge } from '@nodus/ui/components/count-badge';
import { Empty, EmptyDescription, EmptyTitle } from '@nodus/ui/components/empty';

import { useFlashStore } from '../../../../shared/chat/jump-store.js';
import { useProjectFeed } from '../../../../shared/chat/project-space-queries.js';
import { hasAnyUnread } from '../../../../shared/chat/priority-count-badge.js';
import { useFeedViewportRead } from '../../../../shared/chat/use-viewport-read.js';
import { ProjectFeedCardView } from './project-feed-card.js';
import { pickNearestUnreadCard, type UnreadFeedDirection } from './project-feed-nav.helper.js';

/** Допуск в пикселях, в пределах которого считаем пользователя находящимся у дна ленты (#1511). */
const BOTTOM_PIN_THRESHOLD_PX = 36;

/**
 * Общая «Лента» проекта и пространства «Без проекта» (#456, #1510, #1511):
 * - честная хронология активности снизу вверх (`ASC`), **без поля ввода**;
 * - честная автоподклейка к низу (`pinnedToBottomRef` + `ResizeObserver` на контейнере карточек),
 *   чтобы догрузка превью/изменение высоты пузырей не оставляли ленту недокрученной;
 * - автопрочтение постов Канала (`channel_post` с `rootSeq`) через `useFeedViewportRead`.
 */
export function ProjectFeed({
  projectId,
  channelConversationId,
  activeCardId,
  onToggleDiscussion,
  onOpenDiscussion,
  onSwitchTab,
}: {
  projectId: string;
  channelConversationId: string | null;
  activeCardId: string | null;
  onToggleDiscussion: (card: ProjectFeedCard) => void;
  onOpenDiscussion: (card: ProjectFeedCard) => void;
  onSwitchTab: (tab: 'channel' | 'general') => void;
}) {
  const isVirtual = projectId === NO_PROJECT_SPACE_ID;
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const pinnedToBottomRef = useRef(true);
  const loadingOlderRef = useRef(false);
  const prevScrollHeightRef = useRef(0);
  const prevPagesCountRef = useRef(0);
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

  // Сброс флага приклейки к дну при переключении проекта.
  useEffect(() => {
    pinnedToBottomRef.current = true;
    loadingOlderRef.current = false;
    prevPagesCountRef.current = 0;
  }, [projectId]);

  // Поддерживаем приклейку к самому низу при изменении карточек или догружаем историю без скачка.
  useLayoutEffect(() => {
    const vp = viewportRef.current;
    if (!vp || feedQuery.isLoading || cards.length === 0) return;
    if (loadingOlderRef.current) {
      // Компенсируем скролл только когда реально доехала новая страница истории (WS-обновление 1-й страницы не сбивает флаг).
      if (pagesCount > prevPagesCountRef.current) {
        const delta = vp.scrollHeight - prevScrollHeightRef.current;
        if (delta > 0) vp.scrollTop += delta;
        prevPagesCountRef.current = pagesCount;
        loadingOlderRef.current = false;
      }
      return;
    }
    prevPagesCountRef.current = pagesCount;
    if (pinnedToBottomRef.current) {
      vp.scrollTop = vp.scrollHeight;
    }
  }, [cards, feedQuery.isLoading, pagesCount, projectId]);

  // ResizeObserver на внутреннем списке карточек: если пользователь у дна и высота пузыря
  // выросла (дорисовался шрифт, перенос строк или новая строка в превью) — держим низ ровно.
  useEffect(() => {
    const vp = viewportRef.current;
    const content = contentRef.current;
    if (!vp || !content || typeof ResizeObserver === 'undefined') return;
    const keepAtBottom = () => {
      if (pinnedToBottomRef.current && !loadingOlderRef.current) {
        vp.scrollTop = vp.scrollHeight;
      }
    };
    const ro = new ResizeObserver(keepAtBottom);
    ro.observe(content);
    ro.observe(vp);
    return () => ro.disconnect();
  }, [cards.length, projectId]);

  // Отслеживаем ручной скролл пользователя: ушёл вверх — отцепляем от дна; вернулся — снова клеим.
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const onScroll = () => {
      if (loadingOlderRef.current) return;
      const distFromBottom = vp.scrollHeight - vp.scrollTop - vp.clientHeight;
      pinnedToBottomRef.current = distFromBottom <= BOTTOM_PIN_THRESHOLD_PX;
    };
    vp.addEventListener('scroll', onScroll, { passive: true });
    return () => vp.removeEventListener('scroll', onScroll);
  }, [cards.length, projectId]);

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

  const syncDirection = useCallback(() => {
    const next = pickNearestUnreadCard(unreadCards, activeCardId, viewportRef.current);
    if (next) setDirection(next.direction);
  }, [activeCardId, unreadCards]);

  useEffect(() => {
    if (unreadCards.length === 0) return;
    syncDirection();
    const viewport = viewportRef.current;
    if (!viewport) return;
    let raf = 0;
    const onScroll = () => {
      if (raf !== 0) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        syncDirection();
      });
    };
    viewport.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      viewport.removeEventListener('scroll', onScroll);
      if (raf !== 0) window.cancelAnimationFrame(raf);
    };
  }, [cards.length, syncDirection, unreadCards.length]);

  function handleLoadOlder() {
    pinnedToBottomRef.current = false;
    loadingOlderRef.current = true;
    prevPagesCountRef.current = pagesCount;
    prevScrollHeightRef.current = viewportRef.current?.scrollHeight ?? 0;
    const clearIfUnchanged = (nextLen?: number) => {
      if ((nextLen ?? 0) <= prevPagesCountRef.current) loadingOlderRef.current = false;
    };
    void feedQuery
      .fetchNextPage()
      .then((res) => clearIfUnchanged(res.isError ? 0 : res.data?.pages.length))
      .catch(() => clearIfUnchanged(0));
  }

  function jumpToUnread() {
    const target = pickNearestUnreadCard(unreadCards, activeCardId, viewportRef.current);
    if (!target) return;
    pinnedToBottomRef.current = false;
    const el = viewportRef.current?.querySelector<HTMLElement>(
      `[data-feed-card-id="${CSS.escape(target.card.id)}"]`,
    );
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    useFlashStore.getState().flash(target.card.id);
    onOpenDiscussion(target.card);
  }

  if (feedQuery.isLoading) {
    return (
      <div className="flex h-full flex-col justify-end gap-3 bg-chat-zone chat-wallpaper p-4">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="h-24 w-full max-w-2xl animate-pulse rounded-xl bg-muted/40" />
        ))}
      </div>
    );
  }

  if (cards.length === 0) {
    return (
      <div className="flex h-full items-center justify-center bg-chat-zone chat-wallpaper p-6">
        <Empty>
          <EmptyTitle>
            {isVirtual
              ? ui.chat.projectSpace.noProjectFeedEmptyTitle
              : ui.chat.projectSpace.feedEmptyTitle}
          </EmptyTitle>
          <EmptyDescription>
            {isVirtual
              ? ui.chat.projectSpace.noProjectFeedEmptyHint
              : ui.chat.projectSpace.feedEmptyHint}
          </EmptyDescription>
          {!isVirtual ? (
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              <Button
                type="button"
                variant="default"
                size="sm"
                onClick={() => onSwitchTab('general')}
              >
                <MessageSquare className="size-4" strokeWidth={1.75} />
                {ui.chat.projectSpace.feedOpenGeneral}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => onSwitchTab('channel')}
              >
                <Megaphone className="size-4" strokeWidth={1.75} />
                {ui.chat.projectSpace.feedOpenChannel}
              </Button>
            </div>
          ) : null}
        </Empty>
      </div>
    );
  }

  const badgeCount = importantUnreadCount > 0 ? importantUnreadCount : unreadCards.length;

  return (
    <div className="@container relative flex h-full min-h-0 flex-1 flex-col bg-chat-zone chat-wallpaper">
      <div
        ref={viewportRef}
        className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto py-4 pr-4 pl-4 @[480px]:pr-16"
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
          size="icon-sm"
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
          className="absolute bottom-4 inset-e-4 border-border bg-background text-foreground shadow-sm transition-[translate,scale,opacity] duration-200 hover:bg-muted hover:text-foreground"
        >
          {urgentUnreadCount > 0 ? (
            <Zap
              className="size-[16px] text-primary"
              fill="currentColor"
              strokeWidth={0}
              aria-hidden
            />
          ) : (
            <>
              {direction === 'up' ? <ArrowUpIcon /> : <ArrowDownIcon />}
              <span
                data-slot="feed-unread-badge"
                className="absolute top-0 left-1/2 z-10 -translate-x-1/2 -translate-y-1/2"
              >
                <CountBadge
                  count={badgeCount}
                  size="xs"
                  tone={importantUnreadCount > 0 ? 'danger' : 'muted'}
                />
              </span>
            </>
          )}
          <span className="sr-only">
            {urgentUnreadCount > 0
              ? ui.chat.projectSpace.urgentUnreadHint
              : ui.chat.projectSpace.feedScrollToUnread}
          </span>
        </Button>
      ) : null}
    </div>
  );
}
