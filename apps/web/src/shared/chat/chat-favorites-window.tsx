import { ArrowLeft, ArrowUpRight, Star } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ui, type FavoriteCard } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Empty, EmptyTitle } from '@nodus/ui/components/empty';
import { cn } from '@nodus/ui/lib/utils';

import { openCardViaBridge, replaceTopMessengerCard } from '../lib/card-bridge.js';
import { consumeEscape, hasOpenPopperLayer, isEscapePassthrough } from '../lib/overlay-layers.js';
import { DRAWER_WIDTH_TRANSITION } from '../ui/panel/drawer-motion.js';
import { useFrameReady } from '../ui/use-frame-ready.js';
import { useInfiniteSentinel } from '../views/use-infinite-sentinel.js';
import { ChatFavoriteCardRow } from './chat-favorite-card-row.js';
import { useChatHostNavigation } from './chat-host.js';
import { DayChip } from './day-chip.js';
import { useFavorites, useNotesConversationId } from './favorites-api.js';
import { formatDayLabel } from './message-groups.js';
import { useOptimisticFavoriteLabels } from './optimistic-favorite-labels.js';
import { ReactionGlyph } from './reaction-glyph.js';
import { useVaultJump } from './use-vault-jump.js';
import { groupByDay } from './vault-window-body.js';

/** Сводка по одной личной эмодзи-метке внутри текущей беседы. */
interface LabelFacet {
  emoji: string;
  count: number;
}

/**
 * Выдвижное окно «Избранное» поверх правой панели беседы.
 * Показывает личные закладки только текущего чата (серверный фильтр
 * `conversationId`), позволяет фильтровать их по личным эмодзи-меткам,
 * менять метки и снимать звёзды прямо на месте, а по клику мгновенно
 * переходить к сообщению в ленте или треде. Геометрия, шапка и анимация
 * совпадают с `VaultWindow` и `BacklinksWindow`.
 */
export function ChatFavoritesWindow({
  conversationId,
  open,
  onClose,
  headerClass = 'h-14',
}: {
  /** Идентификатор текущей беседы. */
  conversationId: string;
  /** Открыто ли выдвижное окно. */
  open: boolean;
  /** Закрытие окна (возврат к профилю беседы). */
  onClose: () => void;
  /** Высота шапки — совпадает с баром родительской панели (`h-14` или `h-10`). */
  headerClass?: string;
}) {
  const ready = useFrameReady();
  const openedOnceRef = useRef(false);
  if (open) openedOnceRef.current = true;

  // Выбранная метка-фильтр (сбрасывается при смене беседы или закрытии окна).
  const [selectedLabel, setSelectedLabel] = useState<string | null>(null);
  const [prevScope, setPrevScope] = useState(`${conversationId}:${open}`);
  const currentScope = `${conversationId}:${open}`;
  if (prevScope !== currentScope) {
    setPrevScope(currentScope);
    if (!open || !prevScope.startsWith(`${conversationId}:`)) {
      setSelectedLabel(null);
    }
  }

  // Первый Escape закрывает окно избранного, не затрагивая саму панель и чат.
  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Escape' || (event.defaultPrevented && !isEscapePassthrough(event))) return;
      if (hasOpenPopperLayer()) return;
      consumeEscape(event);
      event.preventDefault();
      onClose();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const query = useFavorites({ conversationId }, { enabled: open && conversationId.length > 0 });
  const optimisticLabels = useOptimisticFavoriteLabels((s) => s.labels);
  const notesConversationId = useNotesConversationId();
  const nav = useChatHostNavigation();
  const jump = useVaultJump();

  const allCards = useMemo<FavoriteCard[]>(
    () => (query.data?.pages ?? []).flatMap((page) => page.items),
    [query.data],
  );

  /** Возвращает актуальный состав личных меток с учётом оптимистичного стора. */
  const labelsOf = useMemo(
    () => (card: FavoriteCard) =>
      optimisticLabels.has(card.messageId) ? optimisticLabels.get(card.messageId)! : card.labels,
    [optimisticLabels],
  );

  // Собираем список фактически используемых меток в этом чате и их счётчики.
  const labelFacets = useMemo<LabelFacet[]>(() => {
    const counts = new Map<string, number>();
    for (const card of allCards) {
      for (const emoji of labelsOf(card)) {
        counts.set(emoji, (counts.get(emoji) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([emoji, count]) => ({ emoji, count }));
  }, [allCards, labelsOf]);

  // Если последняя карточка с активной меткой лишилась её — показываем все.
  const activeLabel =
    selectedLabel && labelFacets.some((facet) => facet.emoji === selectedLabel)
      ? selectedLabel
      : null;

  const visibleCards = useMemo(() => {
    const filtered = activeLabel
      ? allCards.filter((card) => labelsOf(card).includes(activeLabel))
      : allCards;
    // Для удобной навигации по чату сортируем по дате оригинала (новые сверху).
    return [...filtered].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [activeLabel, allCards, labelsOf]);

  const groups = useMemo(() => groupByDay(visibleCards), [visibleCards]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  useInfiniteSentinel(scrollRef, sentinelRef, {
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    onLoadMore: () => void query.fetchNextPage(),
  });

  /** Переход в общий чат «Избранное» из любого хоста (мессенджер или карточка). */
  function openNotesChat() {
    if (!notesConversationId) return;
    if (nav) {
      nav.openConversation(notesConversationId, null);
      return;
    }
    if (!replaceTopMessengerCard({ conversationId: notesConversationId, threadRootId: null })) {
      openCardViaBridge({ kind: 'messenger', id: notesConversationId });
    }
  }

  const shown = open && ready;

  return (
    <div
      data-chat-favorites-window-open={open ? 'true' : undefined}
      aria-hidden={!open}
      inert={!open}
      className="pointer-events-none absolute inset-0 z-10 flex justify-end"
    >
      <div
        className={cn(
          'pointer-events-auto flex h-full min-w-0 flex-col overflow-hidden border-l border-border bg-card',
          DRAWER_WIDTH_TRANSITION,
          shown ? 'w-full' : 'w-0',
        )}
      >
        {openedOnceRef.current ? (
          <>
            <div
              className={cn(
                'flex shrink-0 items-center gap-2 border-b border-border px-3',
                headerClass,
              )}
            >
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="shrink-0 hover:bg-accent"
                onClick={onClose}
                aria-label={ui.common.back}
                title={ui.common.back}
              >
                <ArrowLeft />
              </Button>
              <span className="min-w-0 flex-1 truncate text-sm font-medium">
                {ui.chat.favoritesTab}
              </span>
              {notesConversationId ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="shrink-0 hover:bg-accent"
                  onClick={openNotesChat}
                  aria-label={ui.chat.favoritesOpenInNotes}
                  title={ui.chat.favoritesOpenInNotes}
                >
                  <ArrowUpRight />
                </Button>
              ) : null}
            </div>

            {labelFacets.length > 0 ? (
              <div
                className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border/60 px-3 py-2"
                role="group"
                aria-label={ui.chat.favoriteLabelsTitle}
              >
                <button
                  type="button"
                  aria-pressed={activeLabel === null}
                  onClick={() => setSelectedLabel(null)}
                  className={cn(
                    'inline-flex h-[1.4rem] cursor-pointer items-center rounded-full border px-2.5 text-xs font-medium transition-colors',
                    activeLabel === null
                      ? 'border-info/40 bg-info-soft/60 text-info'
                      : 'border-border/70 bg-muted/50 text-muted-foreground hover:bg-accent hover:text-foreground',
                  )}
                >
                  {ui.chat.favoritesFilterAll}
                </button>
                {labelFacets.map((facet) => {
                  const active = activeLabel === facet.emoji;
                  return (
                    <button
                      key={facet.emoji}
                      type="button"
                      aria-pressed={active}
                      aria-label={`${facet.emoji} (${facet.count})`}
                      onClick={() => setSelectedLabel(active ? null : facet.emoji)}
                      className={cn(
                        'inline-flex h-[1.4rem] cursor-pointer items-center gap-1 rounded-full border px-2 text-xs transition-colors',
                        active
                          ? 'border-info/40 bg-info-soft/60 text-info'
                          : 'border-border/70 bg-muted/50 text-muted-foreground hover:bg-accent hover:text-foreground',
                      )}
                    >
                      <ReactionGlyph emoji={facet.emoji} className="size-[0.8rem]" />
                      <span className="font-mono text-[11px] tabular-nums">{facet.count}</span>
                    </button>
                  );
                })}
              </div>
            ) : null}

            <div ref={scrollRef} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto p-3">
              {query.isLoading ? (
                <div className="flex flex-col gap-2">
                  {Array.from({ length: 4 }).map((_, index) => (
                    <div key={index} className="h-16 animate-pulse rounded-lg bg-muted/50" />
                  ))}
                </div>
              ) : visibleCards.length === 0 ? (
                <div className="flex h-full items-center justify-center py-8">
                  <Empty>
                    <Star className="mb-2 size-[1.2rem] text-muted-foreground" strokeWidth={1.75} />
                    <EmptyTitle>{ui.chat.favoritesEmpty}</EmptyTitle>
                  </Empty>
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  {groups.map((group) => (
                    <section key={group.key} className="flex flex-col gap-1.5">
                      <DayChip label={formatDayLabel(group.items[0]!.createdAt)} />
                      {group.items.map((card) => (
                        <ChatFavoriteCardRow
                          key={card.messageId}
                          card={card}
                          labels={labelsOf(card)}
                          onJump={() =>
                            jump(card.conversationId, card.messageId, card.threadRootId)
                          }
                        />
                      ))}
                    </section>
                  ))}
                </div>
              )}
              <div ref={sentinelRef} aria-hidden className="h-px" />
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
