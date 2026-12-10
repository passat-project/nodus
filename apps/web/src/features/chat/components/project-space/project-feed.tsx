import { ArrowDownIcon, ArrowUpIcon, Megaphone, MessageSquare, Zap } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ui, type ProjectFeedCard } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { CountBadge } from '@nodus/ui/components/count-badge';
import { Empty, EmptyDescription, EmptyTitle } from '@nodus/ui/components/empty';

import { useFlashStore } from '../../../../shared/chat/jump-store.js';
import { useProjectFeed } from '../../../../shared/chat/project-space-queries.js';
import { hasAnyUnread } from '../../../../shared/chat/priority-count-badge.js';
import { useFeedViewportRead } from '../../../../shared/chat/use-viewport-read.js';
import { ProjectFeedCardView } from './project-feed-card.js';

/** Направление стрелки навигации к ближайшей непрочитанной карточке «Ленты». */
type UnreadFeedDirection = 'up' | 'down';

/** Выбирает ближайшую к текущему экрану непрочитанную карточку и направление стрелки (канон #1297). */
function pickNearestUnreadCard(
  unreadCards: readonly ProjectFeedCard[],
  activeCardId: string | null,
  viewport: HTMLElement | null,
): { card: ProjectFeedCard; direction: UnreadFeedDirection } | null {
  if (unreadCards.length === 0) return null;
  // Приоритет: срочные молнии → важные (красные) → обычные; при открытой карточке предпочитаем следующую.
  const urgent = unreadCards.filter((c) => c.unread.urgent > 0);
  const important = unreadCards.filter((c) => c.unread.important > 0);
  const base = urgent.length > 0 ? urgent : important.length > 0 ? important : unreadCards;
  const others = activeCardId ? base.filter((c) => c.id !== activeCardId) : base;
  const pool = others.length > 0 ? others : base;

  const vpRect = viewport ? viewport.getBoundingClientRect() : null;
  let best: { card: ProjectFeedCard; direction: UnreadFeedDirection; distance: number } | null =
    null;

  for (const card of pool) {
    let direction: UnreadFeedDirection = 'up';
    let distance = Number.POSITIVE_INFINITY;
    const el = viewport?.querySelector<HTMLElement>(`[data-feed-card-id="${CSS.escape(card.id)}"]`);
    if (el && vpRect) {
      const rect = el.getBoundingClientRect();
      if (rect.bottom <= vpRect.top + 8) {
        direction = 'up';
        distance = vpRect.top - rect.bottom;
      } else if (rect.top >= vpRect.bottom - 8) {
        direction = 'down';
        distance = rect.top - vpRect.bottom;
      } else {
        direction = 'up';
        distance = 0;
      }
    }
    if (!best || distance < best.distance) best = { card, direction, distance };
  }

  return best ? { card: best.card, direction: best.direction } : null;
}

/**
 * Общая «Лента» проекта (#456, В2):
 * - честная хронология активности снизу вверх (`ASC`), **без поля ввода**;
 * - 1 ветка = 1 компактная карточка `ProjectFeedCardView`;
 * - автопрочтение постов Канала (`channel_post` с `rootSeq`) через `useFeedViewportRead`;
 * - кнопка-стрелка по центру снизу 1-в-1 с Каналом (#1297): динамическое направление `↑`/`↓`,
 *   приоритет важных/красных, по клику прокрутка + вспышка `.message-flash` + открытие справа.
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
  const viewportRef = useRef<HTMLDivElement>(null);
  const initialScrolledRef = useRef<string | null>(null);
  const feedQuery = useProjectFeed(projectId);

  const cards = useMemo(() => {
    const pages = feedQuery.data?.pages ?? [];
    // Страницы грузятся назад в историю; разворачиваем в честный ASC (свежее внизу).
    const flat = [...pages].reverse().flatMap((page) => page.items);
    const seen = new Set<string>();
    return flat.filter((item) => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
  }, [feedQuery.data]);

  // При первом открытии проекта прокручиваем «Ленту» в самый низ (к свежему).
  useEffect(() => {
    if (feedQuery.isLoading || cards.length === 0) return;
    if (initialScrolledRef.current === projectId) return;
    initialScrolledRef.current = projectId;
    const el = viewportRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [cards.length, feedQuery.isLoading, projectId]);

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
    () => cards.filter((c) => c.isMember && c.following && hasAnyUnread(c.unread)),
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

  function jumpToUnread() {
    const target = pickNearestUnreadCard(unreadCards, activeCardId, viewportRef.current);
    if (!target) return;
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
          <EmptyTitle>{ui.chat.projectSpace.feedEmptyTitle}</EmptyTitle>
          <EmptyDescription>{ui.chat.projectSpace.feedEmptyHint}</EmptyDescription>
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
            <Button type="button" variant="ghost" size="sm" onClick={() => onSwitchTab('channel')}>
              <Megaphone className="size-4" strokeWidth={1.75} />
              {ui.chat.projectSpace.feedOpenChannel}
            </Button>
          </div>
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
        <div className="mt-auto flex flex-col gap-3">
          {feedQuery.hasNextPage ? (
            <div className="flex justify-center pb-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={feedQuery.isFetchingNextPage}
                onClick={() => void feedQuery.fetchNextPage()}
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

      {/* Единая с Чатом и Каналом (#1297) квадратная кнопка навигации в правом нижнем углу:
          при срочном сообщении — крупная фирменная молния вместо стрелки и счётчика;
          иначе — динамическая стрелка ↑/↓ и счётчик (красный/серый) сверху. */}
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
