import { ArrowLeft, FolderTree, LayoutList, Megaphone, MessageSquare } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import {
  EMPTY_UNREAD_BUCKETS,
  addUnreadBuckets,
  ui,
  type ConversationListItem,
  type ProjectFeedCard,
  type ProjectMessengerItem,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Empty, EmptyTitle } from '@nodus/ui/components/empty';

import { useOpenCard } from '../../../../app/shell/use-card-stack.js';
import { ChannelView } from '../../../../shared/chat/channel-view.js';
import { useProjectConversation } from '../../../../shared/chat/chat-queries.js';
import { ChatPanelToggle, ChatSidePanel } from '../../../../shared/chat/chat-side-panel.js';
import { ConversationPane } from '../../../../shared/chat/conversation-pane.js';
import {
  useProjectChatConversation,
  useProjectNodesSummary,
} from '../../../../shared/chat/project-space-queries.js';
import {
  CardTabStrip,
  CardTabStripAppearContext,
  type CardTabDef,
} from '../../../../shared/ui/entity-card/card-tab-strip.js';
import { ProjectIdentityIcon } from '../../../../shared/ui/project-identity-icon.js';
import { OpenCardButton } from '../open-card-button.js';
import { ProjectDiscussionSplit } from './project-discussion-drawer.js';
import { ProjectFeed } from './project-feed.js';
import { ProjectFoldersTab } from './project-folders-tab.js';
import { useProjectSpaceTargetNav } from './use-project-space-target-nav.js';

export type ProjectSpaceTabId = 'feed' | 'channel' | 'general' | 'folders';

/**
 * Рабочая область выбранного проекта во вкладке «Проекты» мессенджера (#456):
 * - верхний бар `h-14` (маркер + название + шифр + «Открыть проект» + тоггл `ChatSidePanel`);
 * - постоянная полоса `CardTabStrip h-10` (`Лента | Канал | Общий чат | Папки`,
 *   «Папки» скрыта при `!project.hasFolders`, стартовая вкладка — всегда `Лента`);
 * - полновысотная боковая панель `ChatSidePanel` сиблингом справа.
 */
export function ProjectSpace({
  project,
  targetConversationId,
  targetConversation,
  targetThreadRootId,
  onBackToList,
}: {
  project: ProjectMessengerItem;
  /** Целевая беседа внешней навигации (прыжок из поиска/уведомлений/обратных ссылок, Р11 #1395). */
  targetConversationId?: string;
  /** Загруженная мета-информация целевой беседы (для мгновенного выбора вкладки/папки). */
  targetConversation?: ConversationListItem | null;
  /** Целевой тред канала при прыжке в ответ на пост. */
  targetThreadRootId?: string | null;
  /** Возврат к списку проектов на мобильном. */
  onBackToList?: () => void;
}) {
  const openCard = useOpenCard();
  const [activeTab, setActiveTab] = useState<ProjectSpaceTabId>('feed');
  const [activeFeedCard, setActiveFeedCard] = useState<ProjectFeedCard | null>(null);
  const [channelThreadId, setChannelThreadId] = useState<string | null>(null);
  const [activeFolderConv, setActiveFolderConv] = useState<ConversationListItem | null>(null);
  const [activeFolderNodeId, setActiveFolderNodeId] = useState<string | null>(null);
  const [targetNodeId, setTargetNodeId] = useState<string | null>(null);
  const [sidePanelOpen, setSidePanelOpen] = useState(false);

  const { data: channelConv } = useProjectConversation(project.id, true);
  const { data: generalConv } = useProjectChatConversation(project.id, true);
  const { data: nodesSummary } = useProjectNodesSummary(project.id, project.hasFolders);

  const handleNavChannel = useCallback((threadId: string | null) => {
    setActiveTab('channel');
    setActiveFeedCard(null);
    setChannelThreadId(threadId);
  }, []);
  const handleNavGeneral = useCallback(() => {
    setActiveTab('general');
    setActiveFeedCard(null);
  }, []);
  const handleNavFolder = useCallback((nodeId: string) => {
    setActiveTab('folders');
    setActiveFeedCard(null);
    setTargetNodeId(nodeId);
  }, []);

  useProjectSpaceTargetNav({
    targetConversationId,
    targetConversation,
    targetThreadRootId,
    channelConvId: channelConv?.id,
    generalConvId: generalConv?.id,
    nodesSummary,
    onSelectChannel: handleNavChannel,
    onSelectGeneral: handleNavGeneral,
    onSelectFolder: handleNavFolder,
  });

  const foldersUnread = useMemo(
    () =>
      (nodesSummary?.items ?? []).reduce((acc, item) => addUnreadBuckets(acc, item.unread), {
        ...EMPTY_UNREAD_BUCKETS,
      }),
    [nodesSummary],
  );

  const tabs = useMemo<CardTabDef[]>(() => {
    const base: CardTabDef[] = [
      {
        id: 'feed',
        label: ui.chat.projectSpace.spaceTabFeed,
        icon: <LayoutList className="size-4 shrink-0" strokeWidth={1.75} />,
      },
      {
        id: 'channel',
        label: ui.chat.projectSpace.spaceTabChannel,
        icon: <Megaphone className="size-4 shrink-0" strokeWidth={1.75} />,
        unread: channelConv?.unread,
      },
      {
        id: 'general',
        label: ui.chat.projectSpace.spaceTabGeneral,
        icon: <MessageSquare className="size-4 shrink-0" strokeWidth={1.75} />,
        unread: generalConv?.unread,
      },
    ];
    if (project.hasFolders) {
      base.push({
        id: 'folders',
        label: ui.chat.projectSpace.spaceTabFolders,
        icon: <FolderTree className="size-4 shrink-0" strokeWidth={1.75} />,
        unread: foldersUnread,
      });
    }
    return base;
  }, [channelConv?.unread, foldersUnread, generalConv?.unread, project.hasFolders]);

  const effectiveTab: ProjectSpaceTabId =
    activeTab === 'folders' && !project.hasFolders ? 'feed' : activeTab;

  // Активная беседа и цель «Обратных ссылок» для `ChatSidePanel` (Р10 #1395):
  // в «Папках» при выбранной папке — строго её беседа (без fallback на чат проекта, чтобы
  // пустая папка показывала свои обратные ссылки); в остальных вкладках — цель проекта.
  const folderSelected = effectiveTab === 'folders' && activeFolderNodeId !== null;
  const sideConversation = folderSelected
    ? activeFolderConv
    : effectiveTab === 'channel'
      ? (channelConv ?? null)
      : (generalConv ?? channelConv ?? null);
  const sideBacklinkTarget = folderSelected
    ? { kind: 'project_node' as const, id: activeFolderNodeId }
    : { kind: 'project' as const, id: project.id };
  const hasSidePanel = sideConversation !== null || sideBacklinkTarget !== null;

  function handleToggleFeedCard(card: ProjectFeedCard) {
    setActiveFeedCard((prev) => (prev?.id === card.id ? null : card));
  }

  /** Полоса вкладок `h-10` (border-box ровно 40px) — в «Ленте» и «Канале» живёт в левой колонке, чтобы шапка правой панели стояла с ней на одной линии. `CardTabStripAppearContext = false` отключает fade при смене веток, чтобы вкладки не мигали. */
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

  return (
    <div className="relative flex h-full min-h-0 min-w-0 flex-1 overflow-hidden">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {/* Шапка проекта h-14 — на одной горизонтали с шапкой списка слева. */}
        <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border bg-card px-4">
          {onBackToList ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={onBackToList}
              aria-label={ui.common.back}
              className="-ml-2 shrink-0 md:hidden"
            >
              <ArrowLeft className="size-4" strokeWidth={1.75} />
            </Button>
          ) : null}
          <ProjectIdentityIcon
            color={project.color}
            icon={project.icon}
            className="size-8 rounded-lg"
            iconClassName="size-4"
          />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-sm font-semibold text-foreground" title={project.name}>
                {project.name}
              </h2>
              {project.code ? (
                <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
                  {project.code}
                </span>
              ) : null}
              {project.closed ? (
                <span className="inline-flex h-5 shrink-0 items-center rounded bg-muted px-1.5 text-[11px] leading-none font-medium text-muted-foreground">
                  {ui.chat.projectSpace.closedProjectBadge}
                </span>
              ) : null}
            </div>
          </div>

          <div className="ml-auto flex shrink-0 items-center gap-2">
            <OpenCardButton
              label={ui.chat.openProject}
              onClick={() => openCard({ kind: 'project', id: project.id })}
            />
            {hasSidePanel ? (
              <ChatPanelToggle open={sidePanelOpen} onToggle={() => setSidePanelOpen((v) => !v)} />
            ) : null}
          </div>
        </div>

        {/* Тело активной вкладки пространства проекта. */}
        <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
          {effectiveTab === 'feed' ? (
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
                onToggleDiscussion={handleToggleFeedCard}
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
              />
            ) : (
              <div className="flex h-full min-w-0 flex-1 flex-col">
                {tabsBar}
                <div className="flex min-h-0 flex-1 items-center justify-center bg-chat-zone p-6">
                  <Empty>
                    <EmptyTitle>{ui.projects.noChannel}</EmptyTitle>
                  </Empty>
                </div>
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
                  />
                </div>
              ) : (
                <div className="flex min-h-0 flex-1 items-center justify-center bg-chat-zone p-6">
                  <Empty>
                    <EmptyTitle>{ui.projects.noChat}</EmptyTitle>
                  </Empty>
                </div>
              )}
            </div>
          ) : (
            <ProjectFoldersTab
              projectId={project.id}
              header={tabsBar}
              targetNodeId={targetNodeId}
              onActiveConversationChange={setActiveFolderConv}
              onActiveNodeChange={setActiveFolderNodeId}
            />
          )}
        </div>
      </div>

      {hasSidePanel ? (
        <ChatSidePanel
          conversationId={sideConversation?.id ?? null}
          conversation={sideConversation}
          backlinkTarget={sideBacklinkTarget}
          open={sidePanelOpen}
          onClose={() => setSidePanelOpen(false)}
          title={folderSelected ? ui.chat.entityMentions.aboutFolder : ui.chat.aboutProject}
          headerClass="h-14"
        />
      ) : null}
    </div>
  );
}
