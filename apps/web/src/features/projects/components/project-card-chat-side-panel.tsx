import { ui, type ConversationListItem } from '@nodus/contracts';

import { ChatPanelToggle, ChatSidePanel } from '../../../shared/chat/chat-side-panel.js';
import { ChatSearchToggle, type ChatPanelView } from '../../../shared/chat/chat-panel-toggle.js';
import { CARD_TAB_WIDTH } from '../../../shared/ui/entity-card/card-tabs-width.js';
import type { ProjectPanelChatTab } from './use-project-card-chat-panel.js';

/** Слот действий чат-вкладки («Канал»/«Чат») в карточке проекта: лупа поиска и тоггл панели (#1846). */
export function ProjectCardChatActions({
  activeTabId,
  conversationId,
  chatConversationId,
  activePanelTab,
  panelOpen,
  panelView,
  onOpenSearch,
  onTogglePanel,
}: {
  activeTabId: string | undefined;
  conversationId: string | null;
  chatConversationId: string | null;
  activePanelTab: ProjectPanelChatTab | null;
  panelOpen: boolean;
  panelView: ChatPanelView;
  onOpenSearch: (tab: ProjectPanelChatTab) => void;
  onTogglePanel: (tab: ProjectPanelChatTab) => void;
}) {
  const tabKey: ProjectPanelChatTab | null =
    activeTabId === 'channel' && conversationId
      ? 'channel'
      : activeTabId === 'chat' && chatConversationId
        ? 'chat'
        : null;
  if (!tabKey) return null;
  const isOwner = tabKey === activePanelTab;
  return (
    <>
      <ChatSearchToggle
        active={isOwner && panelView === 'search'}
        onOpen={() => onOpenSearch(tabKey)}
      />
      <ChatPanelToggle open={isOwner && panelOpen} onToggle={() => onTogglePanel(tabKey)} />
    </>
  );
}

/** Правая панель карточки проекта: «О проекте» + поиск по беседе (#1846). */
export function ProjectCardChatSidePanel({
  conversation,
  copyLinkOverride,
  panel,
  rendered,
  instantClose,
}: {
  conversation: ConversationListItem;
  copyLinkOverride: string;
  panel: {
    open: boolean;
    view: ChatPanelView;
    close: () => void;
    backFromSearch: () => void;
    openSearch: () => void;
  };
  rendered: boolean;
  instantClose: boolean;
}) {
  return (
    <ChatSidePanel
      conversationId={conversation.id}
      conversation={conversation}
      copyLinkOverride={copyLinkOverride}
      open={panel.open && rendered}
      onClose={panel.close}
      title={ui.chat.aboutProject}
      headerClass="h-10"
      widthPx={CARD_TAB_WIDTH.panelW}
      view={rendered ? panel.view : 'files'}
      onSearchBack={panel.backFromSearch}
      onOpenSearch={panel.openSearch}
      instantClose={instantClose}
    />
  );
}
