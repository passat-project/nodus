import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ui, type ConversationListItem, type UserListItem } from '@nodus/contracts';

import { api } from '../../../shared/api-client.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { useActiveUsersList } from '../../../shared/api/users-list.js';
import { invalidateConversationLists } from '../../../shared/chat/conversation-list-invalidation.js';
import { useDebouncedValue } from '../../../shared/lib/use-debounced-value.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { DesktopOnlyPlaceholder } from '../../../shared/ui/desktop-only-placeholder.js';
import {
  useActiveConversation,
  useChatUnreadSummary,
  useScopedConversations,
} from '../../../shared/chat/chat-queries.js';
import { ChatHostNavigationContext } from '../../../shared/chat/chat-host.js';
import { ConversationOpenResponder } from '../../../shared/chat/conversation-open-responder.js';
import type { MessengerTabId, MessengerWorkTabId } from '../../../shared/chat/messenger-nav.js';
import { useMessengerProjects } from '../../../shared/chat/project-space-queries.js';
import { prefetchStickerPacks } from '../../../shared/chat/sticker-api.js';
import { VoiceMessengerExitGuard } from '../../../shared/chat/voice/voice-mini-player.js';
import { useConversations } from '../api/chat-api.js';
import type { CreateConversationKind } from './chat-create-dialog.js';
import { ChatSettings } from './chat-settings.js';
import { ChatWorkspace } from './chat-workspace.js';
import { MessengerSidebar } from './messenger-sidebar.js';
import { useMessengerProjectSelection } from './messenger-project-selection.js';
import { ProjectSpace } from './project-space/project-space.js';
import { useExternalMessengerTab } from './use-external-messenger-tab.js';
import { useMessengerDismiss } from './use-messenger-dismiss.js';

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
  threadRootId,
  onOpenThread,
  onCloseThread,
  onTabChange,
  dormant = false,
}: {
  tab: ChatTab;
  conversationId?: string;
  onSelectConversation: (conversationId: string, type?: string) => void;
  onOpenConversation?: (conversationId: string, threadRootId: string | null) => void;
  onBackToList?: () => void;
  threadRootId: string | null;
  onOpenThread: (rootId: string) => void;
  onCloseThread: () => void;
  onTabChange?: (tab: ChatTab) => void;
  /** Истина, когда карточка мессенджера в стеке `?cards=` перекрыта другой карточкой. */
  dormant?: boolean;
}) {
  const isMobile = useIsMobile();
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
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [includeClosed, setIncludeClosed] = useState(false);
  const [prevTab, setPrevTab] = useState<ChatTab>(tab);
  if (prevTab !== tab) {
    setPrevTab(tab);
    setIncludeClosed(false);
    setUnreadOnly(false);
    setQuery('');
  }

  const search = useDebouncedValue(isMobile ? '' : query.trim(), 250);
  const { data, isError } = useConversations();
  const tabQuery = useScopedConversations('chats', search, false, unreadOnly);
  const tabItems = useMemo(
    () => tabQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [tabQuery.data],
  );
  const projectsQuery = useMessengerProjects(
    tab === 'projects' ? search : '',
    includeClosed,
    tab === 'projects',
    unreadOnly,
  );
  const projectItems = useMemo(
    () => projectsQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [projectsQuery.data],
  );

  const meId = useAuthStore((s) => s.user?.id);
  const [createKind, setCreateKind] = useState<CreateConversationKind | null>(null);
  const q = isMobile ? '' : query.trim().toLowerCase();
  const { data: usersData } = useActiveUsersList({ enabled: tab === 'chats' && q.length >= 2 });
  const queryClient = useQueryClient();

  useEffect(() => {
    prefetchStickerPacks(queryClient);
  }, [queryClient]);

  const directPeerIds = useMemo(() => {
    const ids = new Set<string>();
    for (const c of tabItems) {
      if (c.type === 'direct') {
        for (const m of c.membersPreview) ids.add(m.id);
      }
    }
    return ids;
  }, [tabItems]);

  const peopleMatches = useMemo(() => {
    if (q.length < 2 || tab !== 'chats') return [];
    return (usersData?.items ?? []).filter(
      (u: UserListItem) =>
        u.status === 'active' &&
        u.id !== meId &&
        u.displayName.toLowerCase().includes(q) &&
        !directPeerIds.has(u.id),
    );
  }, [q, tab, usersData, directPeerIds, meId]);

  async function openDirectChat(userId: string): Promise<void> {
    try {
      const conversation = await api<ConversationListItem>(`/chat/conversations/direct/${userId}`, {
        method: 'POST',
      });
      await api(`/chat/conversations/${conversation.id}`, {
        method: 'PATCH',
        body: { hidden: false },
      });
      await invalidateConversationLists(queryClient);
      setQuery('');
      onSelectConversation(conversation.id, conversation.type);
    } catch {
      setQuery('');
    }
  }

  async function revealAndOpen(conversation: ConversationListItem): Promise<void> {
    try {
      await api(`/chat/conversations/${conversation.id}`, {
        method: 'PATCH',
        body: { hidden: false },
      });
      await invalidateConversationLists(queryClient);
    } finally {
      setQuery('');
      onSelectConversation(conversation.id, conversation.type);
    }
  }

  const active = useActiveConversation(
    conversationId,
    tabItems,
    data?.items,
    data !== undefined || isError,
  );
  useExternalMessengerTab(active, onTabChange);

  const { activeProject, targetSpaceId, selectProject, clearSelection } =
    useMessengerProjectSelection({
      tab,
      conversationId,
      threadRootId,
      active,
      projectItems,
      projectsLoading: projectsQuery.isLoading,
      isFiltered: Boolean(search) || unreadOnly,
      isMobile,
    });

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
        <ChatSettings />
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
            unreadOnly={unreadOnly}
            includeClosed={includeClosed}
            conversationId={conversationId}
            activeProjectId={activeProject?.id}
            projectItems={projectItems}
            projectsLoading={projectsQuery.isLoading}
            tabItems={tabItems}
            tabLoading={tabQuery.isLoading}
            hasNextPage={isProjectsTab ? projectsQuery.hasNextPage : tabQuery.hasNextPage}
            isFetchingNextPage={
              isProjectsTab ? projectsQuery.isFetchingNextPage : tabQuery.isFetchingNextPage
            }
            peopleMatches={peopleMatches}
            createKind={createKind}
            onQueryChange={setQuery}
            onToggleUnreadOnly={() => setUnreadOnly((v) => !v)}
            onToggleIncludeClosed={() => setIncludeClosed((v) => !v)}
            onTabChange={onTabChange}
            onSelectConversation={onSelectConversation}
            onRevealAndOpen={(conv) => void revealAndOpen(conv)}
            onOpenDirectChat={(uid) => void openDirectChat(uid)}
            onSelectProject={selectProject}
            onLoadMore={() =>
              void (isProjectsTab ? projectsQuery.fetchNextPage() : tabQuery.fetchNextPage())
            }
            onCreateKindChange={setCreateKind}
          />
        ) : null}

        {showWorkspace ? (
          isProjectsTab ? (
            activeProject ? (
              <ProjectSpace
                key={activeProject.id}
                project={activeProject}
                targetConversationId={targetMatchesActiveSpace ? conversationId : undefined}
                targetConversation={targetMatchesActiveSpace ? active : null}
                targetThreadRootId={targetMatchesActiveSpace ? threadRootId : null}
                onBackToList={
                  isMobile
                    ? () => {
                        clearSelection();
                        onBackToList?.();
                      }
                    : undefined
                }
              />
            ) : (
              <div className="flex flex-1 items-center justify-center chat-wallpaper bg-chat-zone p-6">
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
            />
          ) : (
            <div className="flex flex-1 items-center justify-center chat-wallpaper bg-chat-zone p-6">
              <span className="inline-flex h-[1.4rem] items-center rounded-full border border-border/50 bg-card/90 px-[0.7rem] text-sm font-medium text-foreground/85 backdrop-blur-sm select-none dark:bg-secondary/75">
                <span className="optical-center">{ui.chat.selectConversation}</span>
              </span>
            </div>
          )
        ) : null}
      </div>
    </ChatHostNavigationContext.Provider>
  );
}
