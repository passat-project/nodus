import { ChevronDown, Plus, Search, X } from 'lucide-react';
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  NO_PROJECT_SPACE_ID,
  totalUnreadBuckets,
  ui,
  type ConversationListItem,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Empty, EmptyTitle } from '@nodus/ui/components/empty';
import { Input } from '@nodus/ui/components/input';
import { cn } from '@nodus/ui/lib/utils';

import {
  isSideBySide,
  MIN_THREAD_W,
  THREAD_DEFAULT_W,
  THREAD_MAX_W,
  threadMaxW,
  threadWidth,
} from '../../../../shared/chat/channel-layout.js';
import {
  useConversationById,
  useProjectSpaceConversations,
  useProjectSpaceSummary,
} from '../../../../shared/chat/project-space-queries.js';
import { useDiscussionPaneEscape } from '../../../../shared/chat/use-discussion-pane-escape.js';
import { SurfaceVisibilityProvider } from '../../../../shared/lib/surface-visibility.js';
import { useDebouncedValue } from '../../../../shared/lib/use-debounced-value.js';
import {
  captureFrozenUnreadRow,
  withFrozenUnreadRow,
  type FrozenUnreadRow,
} from '../../../../shared/chat/unread-filter-freeze.js';
import { openTaskCreate } from '../../../../shared/tasks/task-create-store.js';
import {
  DRAWER_WIDTH_TRANSITION,
  usePresenceValue,
} from '../../../../shared/ui/panel/drawer-motion.js';
import { usePaneWidth } from '../../../../shared/ui/use-pane-width.js';
import { useInfiniteSentinel } from '../../../../shared/views/use-infinite-sentinel.js';
import { UnreadFilterToggle } from '../unread-filter-toggle.js';
import { ProjectEntityDiscussionPane } from './project-entity-discussion-pane.js';
import { ProjectEntityRow } from './project-entity-row.js';

/**
 * Вкладки «Задачи» и «Письма» внутри пространства проекта и «Без проекта» (#1510):
 * - механика сплита 1-в-1 с вкладкой «Папки» (`ResizeObserver`, `usePaneWidth`, мобильный drill-down);
 * - слева локальный поиск + 1-клик фильтр «Только непрочитанные» + кнопка `+` создания задачи;
 * - справа выдвижная панель чата `ProjectEntityDiscussionPane`.
 */
export function ProjectEntityConversationsTab({
  projectId,
  kind,
  header,
  targetConversationId,
  targetNonce = 0,
}: {
  projectId: string;
  kind: 'task' | 'letter';
  header?: ReactNode;
  targetConversationId?: string | null;
  targetNonce?: number;
}) {
  const isVirtual = projectId === NO_PROJECT_SPACE_ID;
  const containerRef = useRef<HTMLDivElement>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  const listScrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const [containerW, setContainerW] = useState(0);
  const [measured, setMeasured] = useState(false);
  const [containerMoving, setContainerMoving] = useState(false);
  const settleTimer = useRef(0);

  const [query, setQuery] = useState('');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [frozenUnread, setFrozenUnread] = useState<FrozenUnreadRow | null>(null);
  const [includeClosed, setIncludeClosed] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(targetConversationId ?? null);
  const { data: spaceSummary } = useProjectSpaceSummary(projectId, true);
  const hasUnread =
    totalUnreadBuckets(kind === 'task' ? spaceSummary?.tasksUnread : spaceSummary?.lettersUnread) >
    0;
  const heldByFrozen =
    unreadOnly && selectedId !== null && frozenUnread?.conversationId === selectedId;
  const activeUnreadOnly = unreadOnly && (hasUnread || heldByFrozen);
  useEffect(() => {
    if (unreadOnly && spaceSummary !== undefined && !hasUnread && !heldByFrozen) {
      setUnreadOnly(false);
    }
  }, [hasUnread, heldByFrozen, spaceSummary, unreadOnly]);
  useEffect(() => {
    if (!selectedId || !unreadOnly) setFrozenUnread(null);
  }, [selectedId, unreadOnly]);

  const appliedTargetRef = useRef<string | null>(
    targetConversationId ? `${targetConversationId}:${targetNonce}` : null,
  );
  useEffect(() => {
    const key = targetConversationId ? `${targetConversationId}:${targetNonce}` : null;
    if (!key || appliedTargetRef.current === key) return;
    appliedTargetRef.current = key;
    setSelectedId(targetConversationId!);
  }, [targetConversationId, targetNonce]);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onResize = () => {
      setContainerW(el.clientWidth);
      setMeasured(true);
      setContainerMoving(true);
      window.clearTimeout(settleTimer.current);
      settleTimer.current = window.setTimeout(() => setContainerMoving(false), 150);
    };
    onResize();
    const ro = new ResizeObserver(onResize);
    ro.observe(el);
    return () => (ro.disconnect(), window.clearTimeout(settleTimer.current));
  }, []);

  const search = useDebouncedValue(query.trim(), 250);
  const listQuery = useProjectSpaceConversations(projectId, kind, {
    search,
    includeClosed,
    unreadOnly: activeUnreadOnly,
  });
  const items = useMemo(
    () => listQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [listQuery.data],
  );
  useInfiniteSentinel(listScrollRef, sentinelRef, {
    hasNextPage: listQuery.hasNextPage,
    isFetchingNextPage: listQuery.isFetchingNextPage,
    onLoadMore: () => void listQuery.fetchNextPage(),
  });

  const selectedInList = useMemo(
    () => (selectedId ? (items.find((c) => c.id === selectedId) ?? null) : null),
    [items, selectedId],
  );
  const fallbackQuery = useConversationById(selectedId, Boolean(selectedId) && !selectedInList);
  const frozenActiveRow =
    activeUnreadOnly && frozenUnread?.conversationId === selectedId ? frozenUnread.row : null;
  const activeConversation = selectedInList ?? fallbackQuery.data ?? frozenActiveRow;
  const displayedItems = useMemo(
    () =>
      withFrozenUnreadRow(
        items,
        activeUnreadOnly && search.length === 0 && frozenUnread?.conversationId === selectedId
          ? frozenUnread
          : null,
        activeConversation,
      ),
    [activeConversation, activeUnreadOnly, frozenUnread, items, search.length, selectedId],
  );

  const maxW = containerW ? threadMaxW(containerW) : THREAD_MAX_W;
  const { width, onDividerDown, dragging } = usePaneWidth({
    storeKey: 'nodus-thread-w-v2',
    defaultW: THREAD_DEFAULT_W,
    minW: MIN_THREAD_W,
    maxW,
    paneRef,
  });

  const open = activeConversation !== null;
  const side = open && isSideBySide(containerW);
  const effW = threadWidth(width, containerW || THREAD_MAX_W);
  const shownConv = usePresenceValue(side ? activeConversation : null);
  const drillOpen = open && measured && !side;

  // Каскад `Escape`: сначала сбрасываем цитату/правку/пересылку/мультивыбор в чате,
  // следующим `Escape` закрываем правую панель обсуждения задачи/письма (#2007).
  useDiscussionPaneEscape({
    open,
    containerRef,
    composerScope: activeConversation ? `conversation:${activeConversation.id}` : null,
    onClose: () => setSelectedId(null),
  });

  const ps = ui.chat.projectSpace;
  const isTask = kind === 'task';
  const emptyTitle = activeUnreadOnly
    ? ps.unreadOnlyEmpty
    : search.length > 0
      ? isTask
        ? ps.projectTasksSearchEmpty
        : ps.projectLettersSearchEmpty
      : isTask
        ? ps.projectTasksEmpty
        : ps.projectLettersEmpty;
  const searchPlaceholder = isTask ? ps.searchTasksPlaceholder : ps.searchLettersPlaceholder;

  const renderDiscussion = (conv: ConversationListItem, drill: boolean) => (
    <ProjectEntityDiscussionPane
      conversation={conv}
      kind={kind}
      drill={drill}
      onClose={() => setSelectedId(null)}
    />
  );

  return (
    <div ref={containerRef} className="relative flex h-full min-h-0 min-w-0 flex-1 overflow-hidden">
      <div className={cn('flex min-h-0 min-w-0 flex-1 flex-col bg-card', drillOpen && 'hidden')}>
        {header}

        <div className="flex shrink-0 items-center gap-1.5 border-b border-border/60 px-3 py-2">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={searchPlaceholder}
              aria-label={ui.common.search}
              className={cn(
                'h-8 pl-8 text-sm',
                hasUnread || activeUnreadOnly
                  ? query
                    ? 'pr-24'
                    : 'pr-[4.75rem]'
                  : query
                    ? 'pr-9'
                    : 'pr-3',
              )}
            />
            <div className="absolute top-1/2 right-1 flex -translate-y-1/2 items-center gap-0.5">
              {query ? (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label={ui.filters.reset}
                  className="flex size-6 items-center justify-center rounded text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3.5" strokeWidth={1.75} />
                </button>
              ) : null}
              {hasUnread || activeUnreadOnly ? (
                <UnreadFilterToggle
                  active={activeUnreadOnly}
                  onToggle={() => {
                    if (unreadOnly) setFrozenUnread(null);
                    setUnreadOnly((v) => !v);
                  }}
                />
              ) : null}
            </div>
          </div>
          {kind === 'task' ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={ui.tasks.createTask}
              title={ui.tasks.createTask}
              onClick={() => openTaskCreate(isVirtual ? {} : { projectId })}
              className="shrink-0 text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <Plus className="size-4" strokeWidth={1.75} />
            </Button>
          ) : null}
        </div>

        <div
          ref={listScrollRef}
          data-no-scrollbar
          className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto py-1"
        >
          {listQuery.isLoading ? (
            <div className="flex flex-col gap-1.5 p-2">
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="h-[72px] animate-pulse rounded-lg bg-muted/40" />
              ))}
            </div>
          ) : displayedItems.length === 0 ? (
            <div className="flex flex-1 items-center justify-center p-6">
              <Empty>
                <EmptyTitle>{emptyTitle}</EmptyTitle>
              </Empty>
            </div>
          ) : (
            displayedItems.map((conversation, index) => (
              <Fragment key={conversation.id}>
                {index > 0 ? (
                  <div aria-hidden data-sep className="mx-4 border-t border-border/50" />
                ) : null}
                <ProjectEntityRow
                  conversation={conversation}
                  active={conversation.id === selectedId}
                  compact={side}
                  showProjectName={isVirtual}
                  onSelect={(item) => {
                    if (activeUnreadOnly) {
                      setFrozenUnread(captureFrozenUnreadRow(displayedItems, item.id));
                    } else {
                      setFrozenUnread(null);
                    }
                    setSelectedId(item.id);
                  }}
                />
              </Fragment>
            ))
          )}

          {listQuery.hasNextPage ? <div ref={sentinelRef} aria-hidden className="h-px" /> : null}
        </div>

        {/* Закреплённый подвал переключения завершённых: всегда у нижнего края, не парит в воздухе (#1510). */}
        {search.length === 0 ? (
          <div className="shrink-0 border-t border-border/60 bg-card px-2 py-1.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setIncludeClosed((v) => !v)}
              className="w-full justify-start text-muted-foreground active:translate-y-0"
            >
              <ChevronDown
                className={cn('size-4 transition-transform', includeClosed && 'rotate-180')}
                strokeWidth={1.75}
              />
              {includeClosed ? ps.hideClosed : ps.showClosed}
            </Button>
          </div>
        ) : null}
      </div>

      {drillOpen && activeConversation ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {header}
          {renderDiscussion(activeConversation, true)}
        </div>
      ) : null}

      <div
        className={cn('relative w-px shrink-0 bg-border transition-opacity', !side && 'opacity-0')}
      >
        {side ? (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={ui.common.resizePanel}
            title={ui.common.resizePanel}
            onPointerDown={onDividerDown}
            className="absolute inset-y-0 left-0 z-10 w-3 cursor-col-resize"
          />
        ) : null}
      </div>

      <div
        ref={paneRef}
        aria-hidden={!side}
        inert={!side}
        style={{ width: side ? effW : 0 }}
        className={cn(
          'relative flex h-full shrink-0 overflow-hidden',
          !dragging && !containerMoving && DRAWER_WIDTH_TRANSITION,
        )}
      >
        {measured && shownConv ? (
          <SurfaceVisibilityProvider visible={side}>
            <div
              style={{ width: dragging ? '100%' : effW }}
              className="flex h-full shrink-0 flex-col"
            >
              {renderDiscussion(shownConv, false)}
            </div>
          </SurfaceVisibilityProvider>
        ) : null}
      </div>
    </div>
  );
}
