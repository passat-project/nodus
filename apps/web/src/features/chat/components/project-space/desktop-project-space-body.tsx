import type { ReactNode } from 'react';
import {
  ui,
  type ConversationListItem,
  type ProjectFeedCard,
  type ProjectMessengerItem,
} from '@nodus/contracts';

import { ChannelView } from '../../../../shared/chat/channel-view.js';
import { ConversationPane } from '../../../../shared/chat/conversation-pane.js';
import { ProjectDiscussionSplit } from './project-discussion-drawer.js';
import { ProjectEntityConversationsTab } from './project-entity-conversations-tab.js';
import { ProjectFeed } from './project-feed.js';
import { ProjectSpaceEmpty } from './project-feed-empty.js';
import { ProjectFoldersTab } from './project-folders-tab.js';
import type { ProjectSpaceTabId } from './project-space.js';

/**
 * Десктопное тело пространства проекта (`>= 768px`, #1510):
 * сохраняет сплит-раскладку с выдвижной правой панелью обсуждения/треда
 * и полосой вкладок `CardTabStrip` (`tabsBar`), сужающейся вместе с левой зоной.
 */
export function DesktopProjectSpaceBody({
  project,
  activeTab,
  tabsBar,
  activeFeedCard,
  channelConv,
  generalConv,
  channelThreadId,
  subTarget,
  onToggleFeedCard,
  onOpenFeedCard,
  onCloseFeedDiscussion,
  onSwitchTab,
  onChannelThreadChange,
}: {
  project: ProjectMessengerItem;
  activeTab: ProjectSpaceTabId;
  tabsBar: ReactNode;
  activeFeedCard: ProjectFeedCard | null;
  channelConv?: ConversationListItem | null;
  generalConv?: ConversationListItem | null;
  channelThreadId: string | null;
  subTarget: { tab: 'folders' | 'tasks' | 'letters'; id: string; nonce: number } | null;
  onToggleFeedCard: (card: ProjectFeedCard) => void;
  onOpenFeedCard: (card: ProjectFeedCard) => void;
  onCloseFeedDiscussion: () => void;
  onSwitchTab: (tab: ProjectSpaceTabId) => void;
  onChannelThreadChange: (threadId: string | null) => void;
}) {
  if (activeTab === 'feed') {
    return (
      <ProjectDiscussionSplit
        projectId={project.id}
        activeCard={activeFeedCard}
        onClose={onCloseFeedDiscussion}
        header={tabsBar}
      >
        <ProjectFeed
          projectId={project.id}
          channelConversationId={channelConv?.id ?? null}
          activeCardId={activeFeedCard?.id ?? null}
          showWallpaper={false}
          onToggleDiscussion={onToggleFeedCard}
          onOpenDiscussion={onOpenFeedCard}
          onSwitchTab={onSwitchTab}
        />
      </ProjectDiscussionSplit>
    );
  }
  if (activeTab === 'channel') {
    return channelConv ? (
      <ChannelView
        conversationId={channelConv.id}
        threadRootId={channelThreadId}
        onOpenThread={onChannelThreadChange}
        onCloseThread={() => onChannelThreadChange(null)}
        header={tabsBar}
        threadBarClass="h-10"
        showWallpaper={false}
      />
    ) : (
      <div className="flex h-full min-w-0 flex-1 flex-col">
        {tabsBar}
        <ProjectSpaceEmpty title={ui.projects.noChannel} />
      </div>
    );
  }
  if (activeTab === 'general') {
    return (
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
    );
  }
  if (activeTab === 'folders') {
    return (
      <ProjectFoldersTab
        key={project.id}
        projectId={project.id}
        header={tabsBar}
        targetNodeId={subTarget?.tab === 'folders' ? subTarget.id : null}
        targetNonce={subTarget?.tab === 'folders' ? subTarget.nonce : 0}
      />
    );
  }
  return (
    <ProjectEntityConversationsTab
      key={`${project.id}:${activeTab}`}
      projectId={project.id}
      kind={activeTab === 'letters' ? 'letter' : 'task'}
      header={tabsBar}
      targetConversationId={subTarget?.tab === activeTab ? subTarget.id : null}
      targetNonce={subTarget?.tab === activeTab ? subTarget.nonce : 0}
    />
  );
}
