import { ChevronDown } from 'lucide-react';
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
import { withFrozenUnreadRow } from '../../../../shared/chat/unread-filter-freeze.js';
import { useUnreadFilterFreeze } from '../../../../shared/chat/use-unread-filter-freeze.js';
import {
  DRAWER_WIDTH_TRANSITION,
  usePresenceValue,
} from '../../../../shared/ui/panel/drawer-motion.js';
import { usePaneWidth } from '../../../../shared/ui/use-pane-width.js';
import { useInfiniteSentinel } from '../../../../shared/views/use-infinite-sentinel.js';
import { ProjectEntityDiscussionPane } from './project-entity-discussion-pane.js';
import { ProjectEntityListToolbar } from './project-entity-list-toolbar.js';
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
  const [includeClosed, setIncludeClosed] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(targetConversationId ?? null);
  const { data: spaceSummary } = useProjectSpaceSummary(projectId, true);
  const hasUnread =
    totalUnreadBuckets(kind === 'task' ? spaceSummary?.tasksUnread : spaceSummary?.lettersUnread) >
    0;
  const { activeUnreadOnly, frozenFor, toggleUnreadOnly, freezeRowOnSelect } =
    useUnreadFilterFreeze({
      hasUnread,
      loaded: spaceSummary !== undefined,
      conversationId: selectedId,
    });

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
  const frozenActive = frozenFor(selectedId);
  const activeConversation = selectedInList ?? fallbackQuery.data ?? frozenActive?.row ?? null;
  const displayedItems = useMemo(
    () => withFrozenUnreadRow(items, search.length === 0 ? frozenActive : null, activeConversation),
    [activeConversation, frozenActive, items, search.length],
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

        <ProjectEntityListToolbar
          kind={kind}
          isVirtual={isVirtual}
          projectId={projectId}
          query={query}
          onQueryChange={setQuery}
          searchPlaceholder={searchPlaceholder}
          showUnreadToggle={hasUnread || activeUnreadOnly}
          unreadOnly={activeUnreadOnly}
          onToggleUnreadOnly={toggleUnreadOnly}
        />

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
                    freezeRowOnSelect(displayedItems, item.id);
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
