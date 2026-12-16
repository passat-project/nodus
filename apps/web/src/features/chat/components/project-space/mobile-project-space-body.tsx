import { useMemo } from 'react';
import {
  ui,
  type ConversationListItem,
  type ProjectFeedCard,
  type ProjectMessengerItem,
} from '@nodus/contracts';

import { ChannelView } from '../../../../shared/chat/channel-view.js';
import { ConversationPane } from '../../../../shared/chat/conversation-pane.js';
import type { CardTabDef } from '../../../../shared/ui/entity-card/card-tab-strip.js';
import {
  MobileTabPager,
  type MobileTabItem,
} from '../../../../shared/ui/entity-card/mobile-tab-pager.js';
import { ProjectDiscussionBody } from './project-discussion-body.js';
import { ProjectEntityConversationsTab } from './project-entity-conversations-tab.js';
import { ProjectFeed } from './project-feed.js';
import { ProjectSpaceEmpty } from './project-feed-empty.js';
import { ProjectFoldersTab } from './project-folders-tab.js';
import type { ProjectSpaceTabId } from './project-space.js';

/**
 * Мобильное тело пространства выбранного проекта (#1619):
 * - подвкладки работают на 60fps `MobileTabPager` с `keepMounted={false}`, чтобы
 *   «Лента» оставалась максимально лёгкой и мгновенной, а остальные вкладки
 *   монтировались только при явном переходе на них;
 * - при открытии обсуждения карточки из «Ленты» скрывает полосу подвкладок и отдаёт
 *   весь экран чату обсуждения (возврат — стрелкой `←` или системной кнопкой «Назад»).
 */
export function MobileProjectSpaceBody({
  project,
  tabs,
  activeTab,
  activeFeedCard,
  channelConv,
  generalConv,
  channelThreadId,
  subTarget,
  onTabChange,
  onToggleFeedCard,
  onOpenFeedCard,
  onCloseFeedDiscussion,
  onChannelThreadChange,
}: {
  project: ProjectMessengerItem;
  tabs: readonly CardTabDef[];
  activeTab: ProjectSpaceTabId;
  activeFeedCard: ProjectFeedCard | null;
  channelConv?: ConversationListItem | null;
  generalConv?: ConversationListItem | null;
  channelThreadId: string | null;
  subTarget: { tab: 'folders' | 'tasks' | 'letters'; id: string; nonce: number } | null;
  onTabChange: (tabId: ProjectSpaceTabId) => void;
  onToggleFeedCard: (card: ProjectFeedCard) => void;
  onOpenFeedCard: (card: ProjectFeedCard) => void;
  onCloseFeedDiscussion: () => void;
  onChannelThreadChange: (threadId: string | null) => void;
}) {
  const pagerTabs = useMemo<MobileTabItem[]>(
    () =>
      tabs.map((tab) => ({
        id: tab.id,
        label: tab.label,
        unread: tab.unread,
      })),
    [tabs],
  );

  // Открытое обсуждение карточки из «Ленты» занимает весь экран без дубля полосы вкладок.
  if (activeTab === 'feed' && activeFeedCard) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <ProjectDiscussionBody
          projectId={project.id}
          card={activeFeedCard}
          drill
          onClose={onCloseFeedDiscussion}
        />
      </div>
    );
  }

  const renderPanel = (tabId: ProjectSpaceTabId) => {
    if (tabId === 'feed') {
      return (
        <ProjectFeed
          projectId={project.id}
          channelConversationId={channelConv?.id ?? null}
          activeCardId={activeFeedCard?.id ?? null}
          showWallpaper={false}
          onToggleDiscussion={onToggleFeedCard}
          onOpenDiscussion={onOpenFeedCard}
          onSwitchTab={(target) => onTabChange(target)}
        />
      );
    }
    if (tabId === 'channel') {
      return channelConv ? (
        <ChannelView
          conversationId={channelConv.id}
          threadRootId={channelThreadId}
          onOpenThread={onChannelThreadChange}
          onCloseThread={() => onChannelThreadChange(null)}
          threadBarClass="h-10"
          showWallpaper={false}
        />
      ) : (
        <ProjectSpaceEmpty title={ui.projects.noChannel} />
      );
    }
    if (tabId === 'general') {
      return generalConv ? (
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
      );
    }
    if (tabId === 'folders') {
      return (
        <ProjectFoldersTab
          key={project.id}
          projectId={project.id}
          targetNodeId={subTarget?.tab === 'folders' ? subTarget.id : null}
          targetNonce={subTarget?.tab === 'folders' ? subTarget.nonce : 0}
        />
      );
    }
    return (
      <ProjectEntityConversationsTab
        key={`${project.id}:${tabId}`}
        projectId={project.id}
        kind={tabId === 'letters' ? 'letter' : 'task'}
        targetConversationId={subTarget?.tab === tabId ? subTarget.id : null}
        targetNonce={subTarget?.tab === tabId ? subTarget.nonce : 0}
      />
    );
  };

  return (
    <MobileTabPager
      label={ui.chat.projectSpace.spaceTabsAria}
      tabs={pagerTabs}
      activeId={activeTab}
      keepMounted={false}
      className="min-w-0 flex-1"
      onTabChange={(id) => onTabChange(id as ProjectSpaceTabId)}
      renderPanel={(id) => (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
          {renderPanel(id as ProjectSpaceTabId)}
        </div>
      )}
    />
  );
}
