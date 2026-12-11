import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  EMPTY_UNREAD_BUCKETS,
  ui,
  type ConversationListItem,
  type ProjectMessengerItem,
  type UserListItem,
} from '@nodus/contracts';
import { Empty, EmptyTitle } from '@nodus/ui/components/empty';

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
import { ProjectSpace } from './project-space/project-space.js';
import { useExternalMessengerTab } from './use-external-messenger-tab.js';

export type ChatTab = MessengerTabId;

/**
 * ЕДИНОЕ тело мессенджера для `/chat` и полноэкранной карточки `messenger:<id>` (#456):
 * 4 рабочие вкладки (`Чаты | Проекты | Задачи | Письма`) + `Настройка`,
 * кнопка `+` строго на «Чатах» и «Задачах» (В4), автоскрытие завершённых и
 * полное пространство проекта (`ProjectList` + `ProjectSpace`).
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
}) {
  const isMobile = useIsMobile();
  const { data: unread } = useChatUnreadSummary();
  const [query, setQuery] = useState('');
  const [includeClosed, setIncludeClosed] = useState(false);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [prevTab, setPrevTab] = useState<ChatTab>(tab);
  if (prevTab !== tab) {
    setPrevTab(tab);
    setIncludeClosed(false);
    setQuery('');
  }

  const search = useDebouncedValue(isMobile ? '' : query.trim(), 250);
  const { data, isError } = useConversations();
  const scope = tab === 'tasks' ? 'tasks' : tab === 'letters' ? 'letters' : 'chats';
  const tabQuery = useScopedConversations(scope, search, includeClosed);
  const tabItems = useMemo(
    () => tabQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [tabQuery.data],
  );
  const projectsQuery = useMessengerProjects(
    tab === 'projects' ? search : '',
    includeClosed,
    tab === 'projects',
  );
  const projectItems = useMemo(
    () => projectsQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [projectsQuery.data],
  );

  const meId = useAuthStore((s) => s.user?.id);
  const [createKind, setCreateKind] = useState<CreateConversationKind | null>(null);
  const q = isMobile ? '' : query.trim().toLowerCase();
  // Полный справочник нужен только при живом поиске коллег (≥2 символов на вкладке «Чаты», #1431).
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

  // Внешняя навигация в беседу проекта (прыжок из поиска/уведомлений/обратных ссылок, Р11 #1395):
  // при смене целевой `conversationId` проект целевой беседы имеет приоритет над `selectedProjectId`.
  const lastNavTargetRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!conversationId || !active?.project) return;
    const navKey = `${conversationId}:${threadRootId ?? ''}`;
    if (lastNavTargetRef.current === navKey) return;
    lastNavTargetRef.current = navKey;
    setSelectedProjectId(active.project.id);
  }, [active?.project, conversationId, threadRootId]);

  const activeProject = useMemo<ProjectMessengerItem | null>(() => {
    if (selectedProjectId) {
      const found = projectItems.find((p) => p.id === selectedProjectId);
      if (found) return found;
    }
    if (active?.project) {
      const byConv = projectItems.find((p) => p.id === active.project?.id);
      if (byConv) return byConv;
      // Если проект ещё не на загруженной странице списка — собираем синтетический элемент,
      // чтобы `ProjectSpace` открылся сразу без потери прыжка.
      if (!selectedProjectId || selectedProjectId === active.project.id) {
        return {
          id: active.project.id,
          name: active.project.name,
          code: active.project.code ?? null,
          color: active.project.color,
          closed: false,
          hasFolders: active.type === 'project_node' || Boolean(active.node),
          pinned: false,
          muted: false,
          unread: { ...EMPTY_UNREAD_BUCKETS },
          lastActivityAt: null,
          lastPreview: null,
        };
      }
    }
    return isMobile ? null : (projectItems[0] ?? null);
  }, [active?.node, active?.project, active?.type, isMobile, projectItems, selectedProjectId]);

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
  const workTab: MessengerWorkTabId =
    tab === 'projects' || tab === 'tasks' || tab === 'letters' ? tab : 'chats';

  return (
    <ChatHostNavigationContext.Provider value={hostNavigation}>
      <ConversationOpenResponder />
      <VoiceMessengerExitGuard />
      <div className="relative flex h-full">
        {showList ? (
          <MessengerSidebar
            tab={tab}
            workTab={workTab}
            isMobile={isMobile}
            unread={unread}
            query={query}
            search={search}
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
            onToggleIncludeClosed={() => setIncludeClosed((v) => !v)}
            onTabChange={onTabChange}
            onSelectConversation={onSelectConversation}
            onRevealAndOpen={(conv) => void revealAndOpen(conv)}
            onOpenDirectChat={(uid) => void openDirectChat(uid)}
            onSelectProject={(project) => setSelectedProjectId(project.id)}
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
                targetConversationId={
                  active?.project?.id === activeProject.id ? conversationId : undefined
                }
                targetConversation={active?.project?.id === activeProject.id ? active : null}
                targetThreadRootId={active?.project?.id === activeProject.id ? threadRootId : null}
                onBackToList={isMobile ? () => setSelectedProjectId(null) : undefined}
              />
            ) : (
              <div className="flex flex-1 items-center justify-center">
                <Empty>
                  <EmptyTitle>{ui.chat.projectSpace.selectProject}</EmptyTitle>
                </Empty>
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
            <div className="flex flex-1 items-center justify-center">
              <Empty>
                <EmptyTitle>{ui.chat.selectConversation}</EmptyTitle>
              </Empty>
            </div>
          )
        ) : null}
      </div>
    </ChatHostNavigationContext.Provider>
  );
}
