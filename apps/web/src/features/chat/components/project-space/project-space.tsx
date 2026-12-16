import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  EMPTY_UNREAD_BUCKETS,
  NO_PROJECT_SPACE_ID,
  addUnreadBuckets,
  totalUnreadBuckets,
  ui,
  type ConversationListItem,
  type ProjectFeedCard,
  type ProjectMessengerItem,
} from '@nodus/contracts';

import { subscribeShellHide } from '../../../../shared/attention/attention-store.js';
import { ChannelView } from '../../../../shared/chat/channel-view.js';
import { useProjectConversation } from '../../../../shared/chat/chat-queries.js';
import { ConversationPane } from '../../../../shared/chat/conversation-pane.js';
import { requestMessageJump } from '../../../../shared/chat/jump-store.js';
import {
  useConversationById,
  useProjectChatConversation,
  useProjectNodesSummary,
  useProjectSpaceSummary,
} from '../../../../shared/chat/project-space-queries.js';
import {
  CardTabStrip,
  CardTabStripAppearContext,
} from '../../../../shared/ui/entity-card/card-tab-strip.js';
import { useIsMobile } from '../../../../shared/lib/use-mobile.js';
import { MobileProjectSpaceBody } from './mobile-project-space-body.js';
import { ProjectDiscussionSplit } from './project-discussion-drawer.js';
import { ProjectEntityConversationsTab } from './project-entity-conversations-tab.js';
import { ProjectFeed } from './project-feed.js';
import { ProjectSpaceEmpty } from './project-feed-empty.js';
import { ProjectFoldersTab } from './project-folders-tab.js';
import { ProjectSidePanel, type ProjectSidePanelView } from './project-side-panel.js';
import { ProjectSpaceHeader, buildProjectSpaceTabs } from './project-space-header.js';
import { useProjectSpaceMobileHistory } from './use-project-space-mobile-history.js';
import { useProjectSpaceTargetNav } from './use-project-space-target-nav.js';

export type ProjectSpaceTabId = 'feed' | 'channel' | 'general' | 'folders' | 'tasks' | 'letters';

/**
 * Рабочая область выбранного проекта или «Без проекта» во вкладке «Проекты» (#456, #1510):
 * шапка `ProjectSpaceHeader`, полоса вкладок `CardTabStrip h-10` и единая боковая панель
 * `ProjectSidePanel` (поиск по проекту + общая панель «О проекте»).
 */
export function ProjectSpace({
  project,
  targetConversationId,
  targetConversation,
  targetThreadRootId,
  onBackToList,
}: {
  project: ProjectMessengerItem;
  targetConversationId?: string;
  targetConversation?: ConversationListItem | null;
  targetThreadRootId?: string | null;
  onBackToList?: () => void;
}) {
  const isMobile = useIsMobile();
  const isVirtual = project.id === NO_PROJECT_SPACE_ID || project.virtual === 'no_project';
  const [activeTab, setActiveTab] = useState<ProjectSpaceTabId>('feed');
  const [activeFeedCard, setActiveFeedCard] = useState<ProjectFeedCard | null>(null);
  const [channelThreadId, setChannelThreadId] = useState<string | null>(null);
  const [subTarget, setSubTarget] = useState<{
    tab: 'folders' | 'tasks' | 'letters';
    id: string;
    nonce: number;
  } | null>(null);
  const jumpSeqRef = useRef(0);
  const [localJump, setLocalJump] = useState<{
    conversationId: string;
    threadRootId: string | null;
    nonce: number;
  } | null>(null);
  const [sidePanelOpen, setSidePanelOpen] = useState(false);
  const [sidePanelView, setSidePanelView] = useState<ProjectSidePanelView>('files');

  // Смена внешнего deep-link сбрасывает незавершённый локальный прыжок, чтобы не перекрывать навигацию.
  useEffect(() => {
    setLocalJump(null);
  }, [targetConversationId, targetThreadRootId]);

  // Закрытие главного окна крестиком `[×]` (уход в трей, #1569): закрываем
  // открытый тред/обсуждение и возвращаем пространство проекта на «Ленту»,
  // чтобы живые чаты канала/папок/задач/писем не висели открытыми при возврате.
  useEffect(
    () =>
      subscribeShellHide(() => {
        setChannelThreadId(null);
        setActiveFeedCard(null);
        setSubTarget(null);
        setLocalJump(null);
        setActiveTab('feed');
      }),
    [],
  );

  const { data: channelConv } = useProjectConversation(project.id, !isVirtual);
  const { data: generalConv } = useProjectChatConversation(project.id, !isVirtual);
  const { data: nodesSummary } = useProjectNodesSummary(
    project.id,
    !isVirtual && project.hasFolders,
  );
  const { data: spaceSummary } = useProjectSpaceSummary(project.id, true);
  const { data: localJumpConv } = useConversationById(
    localJump?.conversationId ?? null,
    Boolean(localJump),
  );

  const handleNavChannel = useCallback((threadId: string | null) => {
    setActiveTab('channel');
    setActiveFeedCard(null);
    setChannelThreadId(threadId);
  }, []);
  const handleNavGeneral = useCallback(() => {
    setActiveTab('general');
    setActiveFeedCard(null);
  }, []);
  const selectSub = useCallback((tab: 'folders' | 'tasks' | 'letters', id: string) => {
    setActiveTab(tab);
    setActiveFeedCard(null);
    setSubTarget((prev) => ({ tab, id, nonce: (prev?.nonce ?? 0) + 1 }));
  }, []);
  const handleNavFolder = useCallback((id: string) => selectSub('folders', id), [selectSub]);
  const handleNavTask = useCallback((id: string) => selectSub('tasks', id), [selectSub]);
  const handleNavLetter = useCallback((id: string) => selectSub('letters', id), [selectSub]);
  const handleJumpApplied = useCallback(() => setLocalJump(null), []);
  const localJumpTarget = useMemo(
    () => (localJump ? { ...localJump, conversation: localJumpConv ?? null } : null),
    [localJump, localJumpConv],
  );

  useProjectSpaceTargetNav({
    targetConversationId,
    targetConversation,
    targetThreadRootId,
    localJump: localJumpTarget,
    channelConvId: channelConv?.id,
    generalConvId: generalConv?.id,
    nodesSummary,
    onSelectChannel: handleNavChannel,
    onSelectGeneral: handleNavGeneral,
    onSelectFolder: handleNavFolder,
    onSelectTask: handleNavTask,
    onSelectLetter: handleNavLetter,
    onLocalJumpApplied: handleJumpApplied,
  });

  const foldersUnread = useMemo(
    () =>
      (nodesSummary?.items ?? []).reduce((acc, item) => addUnreadBuckets(acc, item.unread), {
        ...EMPTY_UNREAD_BUCKETS,
      }),
    [nodesSummary],
  );
  const tasksUnread = spaceSummary?.tasksUnread ?? EMPTY_UNREAD_BUCKETS;
  const lettersUnread = spaceSummary?.lettersUnread ?? EMPTY_UNREAD_BUCKETS;
  const showLettersTab =
    Boolean(spaceSummary?.hasLetters || project.hasLetters) ||
    totalUnreadBuckets(lettersUnread) > 0;

  const tabs = useMemo(
    () =>
      buildProjectSpaceTabs({
        isVirtual,
        hasFolders: project.hasFolders,
        showLettersTab,
        channelUnread: channelConv?.unread,
        generalUnread: generalConv?.unread,
        foldersUnread,
        tasksUnread,
        lettersUnread,
      }),
    [
      channelConv?.unread,
      foldersUnread,
      generalConv?.unread,
      isVirtual,
      lettersUnread,
      project.hasFolders,
      showLettersTab,
      tasksUnread,
    ],
  );

  const effectiveTab: ProjectSpaceTabId = tabs.some((t) => t.id === activeTab) ? activeTab : 'feed';

  const handleJumpConversation = useCallback(
    (convId: string, messageId: string, threadId: string | null) => {
      if (messageId) requestMessageJump(convId, messageId, threadId);
      jumpSeqRef.current += 1;
      setLocalJump({ conversationId: convId, threadRootId: threadId, nonce: jumpSeqRef.current });
    },
    [],
  );

  const tabsBar = (
    <div className="h-10 shrink-0 border-b border-border bg-card">
      <CardTabStripAppearContext value={false}>
        <CardTabStrip
          label={ui.chat.projectSpace.spaceTabsAria}
          tabs={tabs}
          active={effectiveTab}
          tall
          onActivate={(id) => {
            setActiveTab(id as ProjectSpaceTabId);
            if (id !== 'feed') setActiveFeedCard(null);
          }}
        />
      </CardTabStripAppearContext>
    </div>
  );

  const toggleSidePanel = (view: ProjectSidePanelView) => {
    const close =
      sidePanelOpen &&
      (view === 'search' ? sidePanelView === 'search' : sidePanelView !== 'search');
    setSidePanelOpen(!close);
    if (!close) setSidePanelView(view);
  };

  useProjectSpaceMobileHistory({
    enabled: isMobile,
    hasOpenLayer: Boolean(sidePanelOpen || activeFeedCard || channelThreadId),
    onBackCloseLayer: () => {
      if (sidePanelOpen) setSidePanelOpen(false);
      else if (activeFeedCard) setActiveFeedCard(null);
      else if (channelThreadId) setChannelThreadId(null);
    },
  });

  return (
    <div className="relative flex h-full min-h-0 min-w-0 flex-1 overflow-hidden">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <ProjectSpaceHeader
          project={project}
          isVirtual={isVirtual}
          sidePanelOpen={sidePanelOpen}
          sidePanelView={sidePanelView}
          onToggleSearch={() => toggleSidePanel('search')}
          onToggleAbout={() => toggleSidePanel('files')}
          onBackToList={onBackToList}
        />

        <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
          {isMobile ? (
            <MobileProjectSpaceBody
              project={project}
              tabs={tabs}
              activeTab={effectiveTab}
              activeFeedCard={activeFeedCard}
              channelConv={channelConv}
              generalConv={generalConv}
              channelThreadId={channelThreadId}
              subTarget={subTarget}
              onTabChange={(nextTab) => {
                setActiveTab(nextTab);
                if (nextTab !== 'feed') setActiveFeedCard(null);
              }}
              onToggleFeedCard={(card) =>
                setActiveFeedCard((prev) => (prev?.id === card.id ? null : card))
              }
              onOpenFeedCard={setActiveFeedCard}
              onCloseFeedDiscussion={() => setActiveFeedCard(null)}
              onChannelThreadChange={setChannelThreadId}
            />
          ) : effectiveTab === 'feed' ? (
            <ProjectDiscussionSplit
              projectId={project.id}
              activeCard={activeFeedCard}
              onClose={() => setActiveFeedCard(null)}
              header={tabsBar}
            >
              <ProjectFeed
                projectId={project.id}
                channelConversationId={channelConv?.id ?? null}
                activeCardId={activeFeedCard?.id ?? null}
                showWallpaper={false}
                onToggleDiscussion={(card) =>
                  setActiveFeedCard((prev) => (prev?.id === card.id ? null : card))
                }
                onOpenDiscussion={setActiveFeedCard}
                onSwitchTab={(target) => setActiveTab(target)}
              />
            </ProjectDiscussionSplit>
          ) : effectiveTab === 'channel' ? (
            channelConv ? (
              <ChannelView
                conversationId={channelConv.id}
                threadRootId={channelThreadId}
                onOpenThread={setChannelThreadId}
                onCloseThread={() => setChannelThreadId(null)}
                header={tabsBar}
                threadBarClass="h-10"
                showWallpaper={false}
              />
            ) : (
              <div className="flex h-full min-w-0 flex-1 flex-col">
                {tabsBar}
                <ProjectSpaceEmpty title={ui.projects.noChannel} />
              </div>
            )
          ) : effectiveTab === 'general' ? (
            <div className="flex h-full min-w-0 flex-1 flex-col">
              {tabsBar}
              {generalConv ? (
                <div className="flex min-h-0 flex-1">
                  <ConversationPane
                    conversationId={generalConv.id}
                    conversation={generalConv}
                    showAuthor
                    composerPlaceholder={ui.chat.newMessage}
                    showWallpaper={false}
                  />
                </div>
              ) : (
                <ProjectSpaceEmpty title={ui.projects.noChat} />
              )}
            </div>
          ) : effectiveTab === 'folders' ? (
            <ProjectFoldersTab
              key={project.id}
              projectId={project.id}
              header={tabsBar}
              targetNodeId={subTarget?.tab === 'folders' ? subTarget.id : null}
              targetNonce={subTarget?.tab === 'folders' ? subTarget.nonce : 0}
            />
          ) : (
            <ProjectEntityConversationsTab
              key={`${project.id}:${effectiveTab}`}
              projectId={project.id}
              kind={effectiveTab === 'letters' ? 'letter' : 'task'}
              header={tabsBar}
              targetConversationId={subTarget?.tab === effectiveTab ? subTarget.id : null}
              targetNonce={subTarget?.tab === effectiveTab ? subTarget.nonce : 0}
            />
          )}
        </div>
      </div>

      {!isVirtual ? (
        <ProjectSidePanel
          project={project}
          membersConversation={generalConv ?? channelConv ?? null}
          membersCount={spaceSummary?.membersCount ?? project.membersCount ?? 0}
          muted={spaceSummary?.muted ?? project.muted}
          open={sidePanelOpen}
          view={sidePanelView}
          onViewChange={setSidePanelView}
          onClose={() => setSidePanelOpen(false)}
          onJumpConversation={handleJumpConversation}
        />
      ) : null}
    </div>
  );
}
