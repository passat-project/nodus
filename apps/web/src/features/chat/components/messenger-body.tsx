/* eslint-disable nodus-internal/max-lines-warn -- тело мессенджера (списки, проекты, рабочая область, deep-link #1961) */
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { totalUnreadBuckets, ui, type ConversationListItem } from '@nodus/contracts';

import { useChatPeopleSearch } from '../lib/use-chat-people-search.js';
import { useMessengerRecentSearch } from '../lib/use-messenger-recent-search.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { useOfficeConfig } from '../../../shared/files/api.js';
import { isDocumentForNewTab, openDocumentInNewTab } from '../../../shared/files/open-file-tab.js';
import { ViewerHostProvider, type ViewerOpenOptions } from '../../../shared/files/viewer-host.js';
import { useViewerStore, type ViewerTarget } from '../../../shared/files/viewer-store.js';
import { DesktopOnlyPlaceholder } from '../../../shared/ui/desktop-only-placeholder.js';
import {
  useActiveConversation,
  useChatUnreadSummary,
  useConversationById,
  useScopedConversations,
} from '../../../shared/chat/chat-queries.js';
import { useRemovedConversationRedirect } from '../../../shared/chat/use-removed-conversation-redirect.js';
import { ChatHostNavigationContext } from '../../../shared/chat/chat-host.js';
import { ConversationOpenResponder } from '../../../shared/chat/conversation-open-responder.js';
import {
  subscribeMessengerTargetOpen,
  type MessengerTabId,
  type MessengerWorkTabId,
} from '../../../shared/chat/messenger-nav.js';
import { useTabId } from '../../../shared/lib/tab-context.js';
import { useMessengerProjects } from '../../../shared/chat/project-space-queries.js';
import { prefetchStickerPacks } from '../../../shared/chat/sticker-api.js';
import { withFrozenUnreadRow } from '../../../shared/chat/unread-filter-freeze.js';
import { useUnreadFilterFreeze } from '../../../shared/chat/use-unread-filter-freeze.js';
import { VoiceMessengerExitGuard } from '../../../shared/chat/voice/voice-mini-player.js';
import { useConversations } from '../api/chat-api.js';
import type { CreateConversationKind } from './chat-create-dialog.js';
import { ChatWorkspace } from './chat-workspace.js';
import { MessengerSidebar } from './messenger-sidebar.js';
import { useMessengerProjectSelection } from './messenger-project-selection.js';
import { useExternalMessengerTab } from './use-external-messenger-tab.js';
import { useMessengerDismiss } from './use-messenger-dismiss.js';
import { useOpenDirectChat } from './use-open-direct-chat.js';

const LazyChatSettings = lazy(() =>
  import('./chat-settings.js').then((m) => ({ default: m.ChatSettings })),
);
const LazyProjectSpace = lazy(() =>
  import('./project-space/project-space.js').then((m) => ({ default: m.ProjectSpace })),
);

export type ChatTab = MessengerTabId;

/**
 * ЕДИНОЕ тело мессенджера для `/chat` и полноэкранной карточки `messenger:<id>` (#456, #1510):
 * 2 рабочих потока (`Чаты | Проекты`) + `Настройка`, 1-клик фильтр непрочитанных,
 * пространство проекта и виртуальный проект «Без проекта».
 */
export function MessengerBody({
  tab,
  conversationId,
  onSelectConversation,
  onOpenConversation,
  onBackToList,
  onConversationRemoved,
  threadRootId,
  onOpenThread,
  onCloseThread,
  onTabChange,
  selectedProjectId,
  initialProjectId,
  onDesktopSelectProject,
  onSelectProjectId,
  onClearStaleProjectId,
  dormant = false,
}: {
  tab: ChatTab;
  conversationId?: string;
  onSelectConversation: (conversationId: string, type?: string) => void;
  onOpenConversation?: (conversationId: string, threadRootId: string | null) => void;
  onBackToList?: () => void;
  /** Вызывается при выходе/удалении открытой беседы (возврат к списку с `replace: true`, #1687/#1688). */
  onConversationRemoved?: () => void;
  threadRootId: string | null;
  onOpenThread: (rootId: string) => void;
  onCloseThread: () => void;
  onTabChange?: (tab: ChatTab) => void;
  /** Управляемый id открытого проекта (на мобильном живёт в URL `?project=` для кнопки «Назад», #1619). */
  selectedProjectId?: string | null;
  /** Начальный id выбранного проекта на десктопе (сохраняется при снятии `conversationId` из URL, #2052). */
  initialProjectId?: string | null;
  /** Коллбэк ручного выбора проекта на десктопе — очищает устаревший `conversationId` в URL (#2052). */
  onDesktopSelectProject?: (projectId: string) => void;
  /** Смена открытого проекта на мобильном (`string` — открыть, `null` — вернуться в список). */
  onSelectProjectId?: (projectId: string | null) => void;
  /** Очистка осиротевшего `?project=` через `replace: true`, если проект не найден после перезагрузки. */
  onClearStaleProjectId?: () => void;
  /** Истина, когда карточка мессенджера в стеке `?cards=` перекрыта другой карточкой. */
  dormant?: boolean;
}) {
  const isMobile = useIsMobile();
  const tabId = useTabId();
  // Счётчик явных внешних переходов привязан к `target.conversationId`, чтобы при
  // пересылке в ДРУГУЮ задачу не мигал возврат на старую беседу до завершения navigate (#2052).
  const [targetNav, setTargetNav] = useState<{ conversationId: string; nonce: number } | null>(
    null,
  );
  useEffect(() => {
    if (dormant) return;
    return subscribeMessengerTargetOpen((target) => {
      setTargetNav((prev) => ({
        conversationId: target.conversationId,
        nonce: (prev?.nonce ?? 0) + 1,
      }));
    }, tabId);
  }, [dormant, tabId]);
  const targetNavNonce =
    targetNav !== null && targetNav.conversationId === conversationId ? targetNav.nonce : 0;
  const { data: officeConfig } = useOfficeConfig();
  const openGlobalViewer = useViewerStore((s) => s.open);
  // В мессенджере обычный клик открывает привычный быстрый слайдер поверх чата,
  // а колёсико или Ctrl/Cmd/Shift+клик на компьютере — чистую отдельную вкладку
  // `/files/$fileId` для документов (PDF, Office, текст) (#2012).
  const openMessengerFile = useCallback(
    (target: ViewerTarget, options?: ViewerOpenOptions) => {
      if (options?.newTab && !isMobile && isDocumentForNewTab(target, officeConfig)) {
        if (openDocumentInNewTab(target, { background: options.background })) return;
      }
      openGlobalViewer(target);
    },
    [isMobile, officeConfig, openGlobalViewer],
  );
  const rootRef = useRef<HTMLDivElement>(null);
  useMessengerDismiss({
    containerRef: rootRef,
    tab,
    conversationId,
    threadRootId,
    onBackToList,
    onCloseThread,
    dormant,
  });
  const { data: unread } = useChatUnreadSummary();
  const [query, setQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [includeClosed, setIncludeClosed] = useState(false);
  const [prevTab, setPrevTab] = useState<ChatTab>(tab);
  if (prevTab !== tab) {
    setPrevTab(tab);
    setIncludeClosed(false);
    setQuery('');
    setSearchFocused(false);
  }

  const effectiveConversationId = conversationId || undefined;
  const hasUnreadInTab =
    totalUnreadBuckets(tab === 'projects' ? unread?.projects : unread?.chats) > 0;
  const { activeUnreadOnly, frozenFor, toggleUnreadOnly, freezeRowOnSelect } =
    useUnreadFilterFreeze({
      hasUnread: hasUnreadInTab,
      loaded: unread !== undefined,
      conversationId: effectiveConversationId,
      resetKey: tab,
      onEnable: () => setSearchFocused(false),
    });

  const [createKind, setCreateKind] = useState<CreateConversationKind | null>(null);
  const { search, peopleMatches, filterConversations } = useChatPeopleSearch({
    query,
    searchFocused,
    unreadOnly: activeUnreadOnly,
    peopleEnabled: !isMobile && tab === 'chats',
    debounceDisabled: isMobile,
  });
  const { data, isError } = useConversations();
  const tabQuery = useScopedConversations('chats', search, false, activeUnreadOnly);
  const tabItems = useMemo(
    () => tabQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [tabQuery.data],
  );
  const projectsQuery = useMessengerProjects(
    tab === 'projects' ? search : '',
    includeClosed,
    tab === 'projects',
    activeUnreadOnly,
  );
  const projectItems = useMemo(
    () => projectsQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [projectsQuery.data],
  );

  const queryClient = useQueryClient();

  useEffect(() => {
    prefetchStickerPacks(queryClient);
  }, [queryClient]);

  const visibleTabItems = useMemo(
    () => filterConversations(tabItems),
    [filterConversations, tabItems],
  );
  const frozenActive = frozenFor(effectiveConversationId);
  const frozenLatestRow = useConversationById(frozenActive?.conversationId);
  const displayedTabItems = useMemo(
    () =>
      withFrozenUnreadRow(
        visibleTabItems,
        search.length === 0 ? frozenActive : null,
        frozenLatestRow ?? null,
      ),
    [frozenActive, frozenLatestRow, search.length, visibleTabItems],
  );

  const { openDirectChat, revealAndOpen } = useOpenDirectChat({
    setQuery,
    setSearchFocused,
    onSelectConversation,
  });

  // Недавний поиск (#1827): персональная история сотрудников/бесед,
  // открытых из результатов поиска (только desktop-поиск и непустой запрос).
  const meId = useAuthStore((s) => s.user?.id);
  const {
    entries: recentSearch,
    rememberUser,
    rememberConversation,
    clear: clearRecentSearch,
  } = useMessengerRecentSearch(meId);
  function rememberSearchUser(userId: string) {
    if (isMobile || !query.trim()) return;
    const person = peopleMatches.find((item) => item.id === userId);
    if (person) rememberUser(person);
  }
  function handleOpenDirectChat(userId: string) {
    rememberSearchUser(userId);
    void openDirectChat(userId);
  }
  function handleSelectConversation(conversationId: string, type?: string) {
    freezeRowOnSelect(displayedTabItems, conversationId);
    if (!isMobile && query.trim()) {
      const conversation =
        displayedTabItems.find((item) => item.id === conversationId) ??
        tabItems.find((item) => item.id === conversationId) ??
        data?.items.find((item) => item.id === conversationId);
      if (conversation) rememberConversation(conversation);
    }
    onSelectConversation(conversationId, type);
  }
  function handleRevealAndOpen(conversation: ConversationListItem) {
    if (!isMobile && query.trim()) rememberConversation(conversation);
    void revealAndOpen(conversation);
  }

  const active = useActiveConversation(
    effectiveConversationId,
    displayedTabItems,
    data?.items,
    data !== undefined || isError,
  );
  useExternalMessengerTab(active, onTabChange);
  useRemovedConversationRedirect(effectiveConversationId, active, onConversationRemoved);

  const { activeProject, targetSpaceId, selectProject, clearSelection, clearSnapshotOnly } =
    useMessengerProjectSelection({
      tab,
      conversationId,
      threadRootId,
      targetNavNonce,
      active,
      projectItems,
      projectsLoading: projectsQuery.isLoading,
      isFiltered: Boolean(search) || activeUnreadOnly,
      isMobile,
      initialProjectId: isMobile ? undefined : initialProjectId,
      onDesktopSelectProject: isMobile ? undefined : onDesktopSelectProject,
      controlledProjectId: isMobile ? selectedProjectId : undefined,
      onControlledProjectChange: isMobile ? onSelectProjectId : undefined,
    });

  // Если после F5 в URL остался `?project=<id>`, которого нет в загруженном списке открытых
  // проектов (например, архивный проект), снимаем осиротевший параметр через `replace`,
  // чтобы `AppShell` не скрывал `MobileTopBar` над списком проектов (#1619).
  useEffect(() => {
    if (
      isMobile &&
      tab === 'projects' &&
      selectedProjectId &&
      !projectsQuery.isLoading &&
      !activeProject
    ) {
      onClearStaleProjectId?.();
    }
  }, [
    activeProject,
    isMobile,
    onClearStaleProjectId,
    projectsQuery.isLoading,
    selectedProjectId,
    tab,
  ]);

  const hostNavigation = useMemo(
    () => ({
      openConversation:
        onOpenConversation ??
        ((targetId: string, threadId: string | null) => {
          onSelectConversation(targetId);
          if (threadId) onOpenThread(threadId);
        }),
    }),
    [onOpenConversation, onSelectConversation, onOpenThread],
  );

  if (tab === 'settings') {
    if (isMobile) return <DesktopOnlyPlaceholder sectionTitle={ui.chat.tabSettings} />;
    return (
      <div className="relative flex h-full flex-col">
        <Suspense fallback={null}>
          <LazyChatSettings />
        </Suspense>
      </div>
    );
  }

  const isProjectsTab = tab === 'projects';
  const showList = !isMobile || (isProjectsTab ? !activeProject : !active);
  const showWorkspace = !isMobile || (isProjectsTab ? Boolean(activeProject) : Boolean(active));
  const workTab: MessengerWorkTabId = isProjectsTab ? 'projects' : 'chats';
  const targetMatchesActiveSpace =
    Boolean(activeProject) &&
    (targetSpaceId === activeProject?.id || active?.project?.id === activeProject?.id);

  return (
    <ViewerHostProvider open={openMessengerFile} embedded={false}>
      <ChatHostNavigationContext.Provider value={hostNavigation}>
        <ConversationOpenResponder />
        <VoiceMessengerExitGuard />
        <div ref={rootRef} className="relative flex h-full">
          {showList ? (
            <MessengerSidebar
              tab={tab}
              workTab={workTab}
              isMobile={isMobile}
              unread={unread}
              query={query}
              search={search}
              searchFocused={searchFocused}
              unreadOnly={activeUnreadOnly}
              includeClosed={includeClosed}
              conversationId={conversationId}
              activeProjectId={activeProject?.id}
              projectItems={projectItems}
              projectsLoading={projectsQuery.isLoading}
              tabItems={displayedTabItems}
              tabLoading={tabQuery.isLoading}
              hasNextPage={isProjectsTab ? projectsQuery.hasNextPage : tabQuery.hasNextPage}
              isFetchingNextPage={
                isProjectsTab ? projectsQuery.isFetchingNextPage : tabQuery.isFetchingNextPage
              }
              peopleMatches={peopleMatches}
              recentSearch={recentSearch}
              createKind={createKind}
              onQueryChange={setQuery}
              onSearchFocus={() => setSearchFocused(true)}
              onDismissSearch={() => setSearchFocused(false)}
              onClearRecentSearch={clearRecentSearch}
              onToggleUnreadOnly={toggleUnreadOnly}
              onToggleIncludeClosed={() => setIncludeClosed((v) => !v)}
              onTabChange={onTabChange}
              onSelectConversation={handleSelectConversation}
              onRevealAndOpen={handleRevealAndOpen}
              onOpenDirectChat={handleOpenDirectChat}
              onSelectProject={selectProject}
              onLoadMore={() =>
                void (isProjectsTab ? projectsQuery.fetchNextPage() : tabQuery.fetchNextPage())
              }
              onCreateKindChange={setCreateKind}
            />
          ) : null}

          {showWorkspace ? (
            // Общий фон лежит на правом контейнере на всю высоту (включая зону под топ-баром,
            // мини-плеером и лентой вкладок), поэтому при переключении Чаты ↔ Проекты, выборе
            // чата/проекта или сбросе по Esc фон остаётся статичным и не дёргается (#1613).
            <div className="relative flex min-w-0 flex-1 flex-col chat-wallpaper bg-chat-zone">
              {isProjectsTab ? (
                activeProject ? (
                  <Suspense fallback={null}>
                    <LazyProjectSpace
                      key={activeProject.id}
                      project={activeProject}
                      targetConversationId={targetMatchesActiveSpace ? conversationId : undefined}
                      targetConversation={targetMatchesActiveSpace ? active : null}
                      targetThreadRootId={targetMatchesActiveSpace ? threadRootId : null}
                      targetNavNonce={targetMatchesActiveSpace ? targetNavNonce : 0}
                      onBackToList={
                        isMobile
                          ? () => {
                              if (conversationId) {
                                // Deep-link `/chat/<id>` без `?project=` закрывается одной навигацией
                                // `onBackToList`, без конкурирующего `onSelectProjectId(null)`.
                                clearSnapshotOnly();
                                onBackToList?.();
                              } else {
                                clearSelection();
                              }
                            }
                          : undefined
                      }
                    />
                  </Suspense>
                ) : active ? (
                  <ChatWorkspace
                    conversation={active}
                    threadRootId={threadRootId}
                    onOpenThread={onOpenThread}
                    onCloseThread={onCloseThread}
                    onBackToList={onBackToList}
                    onConversationRemoved={onConversationRemoved}
                    showWallpaper={false}
                  />
                ) : (
                  <div className="flex flex-1 items-center justify-center p-6">
                    <span className="inline-flex h-[1.4rem] items-center rounded-full border border-border/50 bg-card/90 px-[0.7rem] text-sm font-medium text-foreground/85 backdrop-blur-sm select-none dark:bg-secondary/75">
                      <span className="optical-center">{ui.chat.projectSpace.selectProject}</span>
                    </span>
                  </div>
                )
              ) : active ? (
                <ChatWorkspace
                  conversation={active}
                  threadRootId={threadRootId}
                  onOpenThread={onOpenThread}
                  onCloseThread={onCloseThread}
                  onBackToList={onBackToList}
                  onConversationRemoved={onConversationRemoved}
                  showWallpaper={false}
                />
              ) : (
                <div className="flex flex-1 items-center justify-center p-6">
                  <span className="inline-flex h-[1.4rem] items-center rounded-full border border-border/50 bg-card/90 px-[0.7rem] text-sm font-medium text-foreground/85 backdrop-blur-sm select-none dark:bg-secondary/75">
                    <span className="optical-center">{ui.chat.selectConversation}</span>
                  </span>
                </div>
              )}
            </div>
          ) : null}
        </div>
      </ChatHostNavigationContext.Provider>
    </ViewerHostProvider>
  );
}
