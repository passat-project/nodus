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
import { useProjectConversation } from '../../../../shared/chat/chat-queries.js';
import { threadWithPanelFits } from '../../../../shared/chat/channel-layout.js';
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
import { useElementFits } from '../../../../shared/ui/use-element-fits.js';
import { DesktopProjectSpaceBody } from './desktop-project-space-body.js';
import { MobileProjectSpaceBody } from './mobile-project-space-body.js';
import { PROJECT_PANEL_W, ProjectSidePanel } from './project-side-panel.js';
import { ProjectSpaceHeader, buildProjectSpaceTabs } from './project-space-header.js';
import { useProjectSpaceMobileHistory } from './use-project-space-mobile-history.js';
import { useProjectSpacePanelThread } from './use-project-space-panel-thread.js';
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
  targetNavNonce = 0,
  onBackToList,
}: {
  project: ProjectMessengerItem;
  targetConversationId?: string;
  targetConversation?: ConversationListItem | null;
  targetThreadRootId?: string | null;
  /** Счётчик явных внешних переходов к той же беседе (например, повторная пересылка, #2052). */
  targetNavNonce?: number;
  onBackToList?: () => void;
}) {
  const isMobile = useIsMobile();
  const isVirtual = project.id === NO_PROJECT_SPACE_ID || project.virtual === 'no_project';
  const [activeTab, setActiveTab] = useState<ProjectSpaceTabId>('feed');
  const [activeFeedCard, setActiveFeedCard] = useState<ProjectFeedCard | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const hostFitsWithPanel = useElementFits(
    hostRef,
    (width) => width > 0 && threadWithPanelFits(width, PROJECT_PANEL_W),
  );
  const {
    channelThreadId,
    handleChannelThreadChange,
    closeChannelThread,
    sidePanelOpen,
    sidePanelView,
    setSidePanelView,
    panelInstantClose,
    toggleSidePanel,
    closeSidePanel,
  } = useProjectSpacePanelThread({ fitsWithPanel: hostFitsWithPanel, isMobile });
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

  // Смена внешнего deep-link или повторный переход сбрасывает незавершённый локальный прыжок.
  useEffect(() => {
    setLocalJump(null);
  }, [targetConversationId, targetThreadRootId, targetNavNonce]);

  // Закрытие главного окна крестиком `[×]` (уход в трей, #1569): закрываем
  // открытый тред/обсуждение и возвращаем пространство проекта на «Ленту»,
  // чтобы живые чаты канала/папок/задач/писем не висели открытыми при возврате.
  useEffect(
    () =>
      subscribeShellHide(() => {
        closeChannelThread();
        setActiveFeedCard(null);
        setSubTarget(null);
        setLocalJump(null);
        setActiveTab('feed');
      }),
    [closeChannelThread],
  );

  const showFoldersTab = !isVirtual && (project.hasFolders || subTarget?.tab === 'folders');
  const { data: channelConv } = useProjectConversation(project.id, !isVirtual);
  const { data: generalConv } = useProjectChatConversation(project.id, !isVirtual);
  const { data: nodesSummary } = useProjectNodesSummary(project.id, showFoldersTab);
  const { data: spaceSummary } = useProjectSpaceSummary(project.id, true);
  const { data: localJumpConv } = useConversationById(
    localJump?.conversationId ?? null,
    Boolean(localJump),
  );

  const handleNavChannel = useCallback(
    (threadId: string | null) => {
      setActiveTab('channel');
      setActiveFeedCard(null);
      handleChannelThreadChange(threadId);
    },
    [handleChannelThreadChange],
  );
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
    projectId: isVirtual ? null : project.id,
    targetConversationId,
    targetConversation,
    targetThreadRootId,
    targetNavNonce,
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
        hasFolders: showFoldersTab,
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
      showFoldersTab,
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

  const mobileLayerDepth =
    Number(sidePanelOpen) + Number(Boolean(activeFeedCard)) + Number(Boolean(channelThreadId));

  useProjectSpaceMobileHistory({
    enabled: isMobile,
    layerDepth: mobileLayerDepth,
    onBackCloseLayer: (steps) => {
      let remaining = steps;
      if (remaining > 0 && sidePanelOpen) {
        closeSidePanel();
        remaining -= 1;
      }
      if (remaining > 0 && activeFeedCard) {
        setActiveFeedCard(null);
        remaining -= 1;
      }
      if (remaining > 0 && channelThreadId) {
        closeChannelThread();
      }
    },
  });

  return (
    <div ref={hostRef} className="relative flex h-full min-h-0 min-w-0 flex-1 overflow-hidden">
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
              onChannelThreadChange={handleChannelThreadChange}
            />
          ) : (
            <DesktopProjectSpaceBody
              project={project}
              activeTab={effectiveTab}
              tabsBar={tabsBar}
              activeFeedCard={activeFeedCard}
              channelConv={channelConv}
              generalConv={generalConv}
              channelThreadId={channelThreadId}
              subTarget={subTarget}
              onToggleFeedCard={(card) =>
                setActiveFeedCard((prev) => (prev?.id === card.id ? null : card))
              }
              onOpenFeedCard={setActiveFeedCard}
              onCloseFeedDiscussion={() => setActiveFeedCard(null)}
              onSwitchTab={setActiveTab}
              onChannelThreadChange={handleChannelThreadChange}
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
          onClose={closeSidePanel}
          onJumpConversation={handleJumpConversation}
          instantClose={panelInstantClose}
        />
      ) : null}
    </div>
  );
}
