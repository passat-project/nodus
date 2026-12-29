import { ArrowLeft, ArrowUpRight, Star } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ui, type FavoriteCard } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Empty, EmptyTitle } from '@nodus/ui/components/empty';
import { cn } from '@nodus/ui/lib/utils';

import { useViewerStore } from '../files/viewer-store.js';
import { openCardViaBridge, replaceTopMessengerCard } from '../lib/card-bridge.js';
import {
  consumeEscape,
  hasOpenPopperLayer,
  isEscapePassthrough,
  queryVisibleDialogs,
} from '../lib/overlay-layers.js';
import { DRAWER_WIDTH_TRANSITION } from '../ui/panel/drawer-motion.js';
import { useFrameReady } from '../ui/use-frame-ready.js';
import { useInfiniteSentinel } from '../views/use-infinite-sentinel.js';
import { ChatFavoriteCardRow } from './chat-favorite-card-row.js';
import {
  FavoritesLabelBar,
  groupByFavoritedDay,
  type LabelFacet,
} from './chat-favorites-helpers.js';
import { useChatHostNavigation } from './chat-host.js';
import { DayChip } from './day-chip.js';
import { useFavorites, useNotesConversationId } from './favorites-api.js';
import { useJumpStore } from './jump-store.js';
import { useMediaLightboxStore } from './media-lightbox-store.js';
import { formatDayLabel } from './message-groups.js';
import { stageMessengerConversation, stageMessengerThread } from './messenger-nav.js';
import { useOptimisticFavoriteLabels } from './optimistic-favorite-labels.js';
import { useVaultJump } from './use-vault-jump.js';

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
  onJump,
  onAfterJump,
}: {
  /** Идентификатор текущей беседы. */
  conversationId: string;
  /** Открыто ли выдвижное окно. */
  open: boolean;
  /** Закрытие окна (возврат к профилю беседы). */
  onClose: () => void;
  /** Высота шапки — совпадает с баром родительской панели (`h-14` или `h-10`). */
  headerClass?: string;
  /** Переопределение перехода к сообщению (например, переключение на вкладку чата в карточке задачи). */
  onJump?: (card: FavoriteCard) => void;
  /** Колбэк после перехода к сообщению (на мобильных закрывает полноэкранную боковую панель). */
  onAfterJump?: () => void;
}) {
  const ready = useFrameReady();
  const openedOnceRef = useRef(false);
  if (open) openedOnceRef.current = true;
  const containerRef = useRef<HTMLDivElement>(null);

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

  // Первый Escape закрывает окно избранного, уступая верхним слайдерам,
  // просмотрщикам, поповерам и текстовым полям (канон ChatSidePanel / VaultWindow).
  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Escape' || (event.defaultPrevented && !isEscapePassthrough(event))) return;
      if (
        useViewerStore.getState().target ||
        useMediaLightboxStore.getState().request ||
        hasOpenPopperLayer()
      ) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target?.closest?.('input, textarea, select')) return;
      const dialogs = queryVisibleDialogs();
      if (dialogs.length > 0) {
        const top = dialogs[dialogs.length - 1];
        const mine = containerRef.current?.closest('[role="dialog"]') ?? null;
        if (top !== mine) return;
      }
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

  // Сохраняем серверный порядок `favoritedAt DESC`, чтобы догрузка страниц не переставляла ленту.
  const visibleCards = useMemo(
    () =>
      activeLabel ? allCards.filter((card) => labelsOf(card).includes(activeLabel)) : allCards,
    [activeLabel, allCards, labelsOf],
  );

  const groups = useMemo(() => groupByFavoritedDay(visibleCards), [visibleCards]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const { fetchNextPage } = query;
  const handleLoadMore = useCallback(() => {
    void fetchNextPage();
  }, [fetchNextPage]);
  // Автодогрузка выключена в закрытом окне и при активном клиентском фильтре по метке,
  // чтобы редкая метка не выкачивала все страницы каскадом.
  useInfiniteSentinel(scrollRef, sentinelRef, {
    hasNextPage: open && activeLabel === null && query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    onLoadMore: handleLoadMore,
  });

  function handleCardJump(card: FavoriteCard) {
    if (onJump) {
      onJump(card);
      onAfterJump?.();
      return;
    }
    // В карточках сущностей вне мессенджера `nav === null`, поэтому ответ в
    // обсуждении открываем через карточку мессенджера с нужным тредом (#1691).
    if (card.threadRootId && !nav) {
      useJumpStore.getState().request(card.conversationId, card.messageId, card.threadRootId);
      stageMessengerConversation(card.conversationId);
      stageMessengerThread(card.conversationId, card.threadRootId);
      openCardViaBridge({ kind: 'messenger', id: card.conversationId });
      onAfterJump?.();
      return;
    }
    jump(card.conversationId, card.messageId, card.threadRootId);
    onAfterJump?.();
  }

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
      ref={containerRef}
      data-chat-favorites-window-open={open ? 'true' : undefined}
      data-chat-subwindow-open={open ? 'true' : undefined}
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

            <FavoritesLabelBar
              facets={labelFacets}
              activeLabel={activeLabel}
              onSelect={setSelectedLabel}
            />

            <div ref={scrollRef} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto p-3">
              {query.isLoading ? (
                <div className="flex flex-col gap-2">
                  {Array.from({ length: 4 }).map((_, index) => (
                    <div key={index} className="h-16 animate-pulse rounded-lg bg-muted/50" />
                  ))}
                </div>
              ) : query.isError ? (
                <div className="flex h-full items-center justify-center py-8">
                  <Empty>
                    <Star className="mb-2 size-[1.2rem] text-muted-foreground" strokeWidth={1.75} />
                    <EmptyTitle>{ui.common.loadError}</EmptyTitle>
                  </Empty>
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
                      <DayChip label={formatDayLabel(group.items[0]!.favoritedAt)} />
                      {group.items.map((card) => (
                        <ChatFavoriteCardRow
                          key={card.messageId}
                          card={card}
                          labels={labelsOf(card)}
                          onJump={() => handleCardJump(card)}
                        />
                      ))}
                    </section>
                  ))}
                  {activeLabel !== null && query.hasNextPage ? (
                    <button
                      type="button"
                      onClick={handleLoadMore}
                      disabled={query.isFetchingNextPage}
                      className="w-full cursor-pointer rounded-lg px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-60"
                    >
                      {query.isFetchingNextPage ? ui.chat.searchLoading : ui.search.showMore}
                    </button>
                  ) : null}
                  {query.isFetchingNextPage ? (
                    <div className="py-1 text-center text-xs text-muted-foreground">
                      {ui.chat.searchLoading}
                    </div>
                  ) : null}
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
