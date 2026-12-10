import { ArrowDown, Megaphone, MessageSquare } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';
import { ui, type ProjectFeedCard } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Empty, EmptyDescription, EmptyTitle } from '@nodus/ui/components/empty';

import { useProjectFeed } from '../../../../shared/chat/project-space-queries.js';
import { hasAnyUnread } from '../../../../shared/chat/priority-count-badge.js';
import { useFeedViewportRead } from '../../../../shared/chat/use-viewport-read.js';
import { ProjectFeedCardView } from './project-feed-card.js';

/**
 * Общая «Лента» проекта (#456, В2):
 * - честная хронология активности снизу вверх (`ASC`), **без поля ввода**;
 * - 1 ветка = 1 компактная карточка `ProjectFeedCardView`;
 * - автопрочтение постов Канала (`channel_post` с `rootSeq`) через `useFeedViewportRead`;
 * - кнопка-стрелка перехода к ближайшей непрочитанной карточке (#1297).
 */
export function ProjectFeed({
  projectId,
  channelConversationId,
  activeCardId,
  onToggleDiscussion,
  onSwitchTab,
}: {
  projectId: string;
  channelConversationId: string | null;
  activeCardId: string | null;
  onToggleDiscussion: (card: ProjectFeedCard) => void;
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

  const firstUnreadCard = useMemo(
    () => cards.find((c) => c.isMember && c.following && hasAnyUnread(c.unread)) ?? null,
    [cards],
  );

  function jumpToUnread() {
    if (!firstUnreadCard || !viewportRef.current) return;
    const target = viewportRef.current.querySelector<HTMLElement>(
      `[data-feed-card-id="${firstUnreadCard.id}"]`,
    );
    target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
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

  return (
    <div className="relative flex h-full min-h-0 flex-1 flex-col bg-chat-zone chat-wallpaper">
      <div
        ref={viewportRef}
        className={
          firstUnreadCard
            ? 'flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto px-4 pt-4 pb-14'
            : 'flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto px-4 py-4'
        }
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

      {firstUnreadCard ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={jumpToUnread}
          aria-label={ui.chat.projectSpace.feedScrollToUnread}
          className="absolute right-4 bottom-4 rounded-full border border-border bg-card shadow-sm hover:bg-accent"
        >
          <ArrowDown className="size-4" strokeWidth={1.75} />
          {ui.chat.projectSpace.feedScrollToUnread}
        </Button>
      ) : null}
    </div>
  );
}
