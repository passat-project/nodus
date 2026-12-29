import { ArrowLeft, CornerUpLeft, MessageSquare } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';
import { ui, type EntityBacklinkItem } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Empty, EmptyDescription, EmptyTitle } from '@nodus/ui/components/empty';
import { cn } from '@nodus/ui/lib/utils';

import { formatTime, shortPersonName } from '../lib/format.js';
import { openCardViaBridge, replaceTopMessengerCard } from '../lib/card-bridge.js';
import { localIsoDay } from '../lib/local-day.js';
import { consumeEscape, isEscapePassthrough } from '../lib/overlay-layers.js';
import { DRAWER_WIDTH_TRANSITION } from '../ui/panel/drawer-motion.js';
import { useFrameReady } from '../ui/use-frame-ready.js';
import { useInfiniteSentinel } from '../views/use-infinite-sentinel.js';
import { backlinkItems, useEntityBacklinks, type BacklinkTarget } from './backlinks-api.js';
import { DayChip } from './day-chip.js';
import { useJumpStore } from './jump-store.js';
import { formatDayLabel } from './message-groups.js';
import { InlineEntityText } from './message-text.js';
import { stageMessengerConversation, stageMessengerThread } from './messenger-nav.js';

/** Группирует обратные ссылки по локальному дню (новые сверху — серверный порядок `createdAt DESC`). */
function groupByDay(items: readonly EntityBacklinkItem[]) {
  const groups: Array<{ day: string; items: EntityBacklinkItem[] }> = [];
  for (const item of items) {
    const day = localIsoDay(item.createdAt) ?? item.createdAt.slice(0, 10);
    const last = groups[groups.length - 1];
    if (last && last.day === day) {
      last.items.push(item);
    } else {
      groups.push({ day, items: [item] });
    }
  }
  return groups;
}

/** Переход к исходному сообщению обратной ссылки (единый паттерн `useOpenSearchHit`, Р10 #1395). */
function jumpToBacklink(item: EntityBacklinkItem) {
  stageMessengerConversation(item.conversationId);
  useJumpStore.getState().request(item.conversationId, item.messageId, item.threadRootId);
  if (
    !replaceTopMessengerCard({
      conversationId: item.conversationId,
      threadRootId: item.threadRootId,
    })
  ) {
    stageMessengerThread(item.conversationId, item.threadRootId);
    openCardViaBridge({ kind: 'messenger', id: item.conversationId });
  }
}

/**
 * Выдвижное окно «Обратные ссылки» поверх правой панели сущности (#1395, В3/Р10):
 * повторяет геометрию, анимацию и шапку `VaultWindow` (стрелка «Назад» слева,
 * без крестика), группирует упоминания по дням, рендерит сниппет через
 * `InlineEntityText passive` и переходит к исходному сообщению по клику.
 */
export function BacklinksWindow({
  target,
  open,
  onClose,
  headerClass = 'h-14',
}: {
  target: BacklinkTarget | null;
  open: boolean;
  onClose: () => void;
  /** Высота верхней строки — совпадает с шапкой родительской панели (`h-14` или `h-10`). */
  headerClass?: string;
}) {
  const ready = useFrameReady();
  const openedOnceRef = useRef(false);
  if (open) openedOnceRef.current = true;

  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Escape' || (event.defaultPrevented && !isEscapePassthrough(event))) return;
      consumeEscape(event);
      event.preventDefault();
      onClose();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const query = useEntityBacklinks(target, open);
  const items = useMemo(() => backlinkItems(query), [query]);
  const dayGroups = useMemo(() => groupByDay(items), [items]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  useInfiniteSentinel(scrollRef, sentinelRef, {
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    onLoadMore: () => void query.fetchNextPage(),
  });

  const shown = open && ready;

  return (
    <div
      data-chat-subwindow-open={open ? 'true' : undefined}
      aria-hidden={!open}
      inert={!open}
      className={cn(
        'absolute inset-0 z-20 overflow-hidden bg-card',
        DRAWER_WIDTH_TRANSITION,
        shown ? 'w-full opacity-100' : 'pointer-events-none w-0 opacity-0',
      )}
    >
      <div className="flex h-full w-full flex-col bg-card">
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
          <span className="truncate text-sm font-semibold text-foreground">
            {ui.chat.entityMentions.backlinksTitle}
          </span>
        </div>

        <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
          {!openedOnceRef.current ? null : query.isLoading ? (
            <div className="flex flex-col gap-2">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="h-16 animate-pulse rounded-lg bg-muted/50" />
              ))}
            </div>
          ) : items.length === 0 ? (
            <div className="flex h-full items-center justify-center py-8">
              <Empty>
                <CornerUpLeft className="mb-2 size-5 text-muted-foreground" strokeWidth={1.75} />
                <EmptyTitle>{ui.chat.entityMentions.backlinksEmpty}</EmptyTitle>
                <EmptyDescription>{ui.chat.entityMentions.backlinksEmptyHint}</EmptyDescription>
              </Empty>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {dayGroups.map((group) => (
                <div key={group.day} className="flex flex-col gap-1.5">
                  <div className="flex justify-center py-0.5">
                    <DayChip label={formatDayLabel(group.items[0]!.createdAt)} />
                  </div>
                  {group.items.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => jumpToBacklink(item)}
                      className="flex w-full cursor-pointer flex-col gap-1 rounded-lg border border-border/70 bg-background/60 p-2.5 text-left transition-colors hover:border-border hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <div className="flex items-center gap-1.5 text-xs">
                        <MessageSquare
                          className="size-3.5 shrink-0 text-muted-foreground"
                          strokeWidth={1.75}
                          aria-hidden
                        />
                        <span
                          className="min-w-0 flex-1 truncate font-medium text-foreground"
                          title={item.conversationTitle}
                        >
                          {item.conversationTitle}
                        </span>
                        <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                          {formatTime(item.createdAt)}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-muted-foreground">
                        <span className="truncate font-medium text-foreground/80">
                          {shortPersonName(item.author.displayName)}
                        </span>
                        {item.projectName ? (
                          <>
                            <span aria-hidden>·</span>
                            <span className="truncate">{item.projectName}</span>
                          </>
                        ) : null}
                        {item.threadRootId ? (
                          <>
                            <span aria-hidden>·</span>
                            <span>{ui.chat.entityMentions.backlinksInThread}</span>
                          </>
                        ) : null}
                      </div>

                      <div className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                        <InlineEntityText text={item.snippet} passive maxLinks={4} />
                      </div>
                    </button>
                  ))}
                </div>
              ))}

              <div ref={sentinelRef} className="h-1" />
              {query.isFetchingNextPage ? (
                <div className="py-2 text-center text-xs text-muted-foreground">
                  {ui.chat.entityMentions.autocompleteLoading}
                </div>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
