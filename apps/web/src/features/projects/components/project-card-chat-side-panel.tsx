import { ui, type ConversationListItem } from '@nodus/contracts';

import { ChatSidePanel } from '../../../shared/chat/chat-side-panel.js';
import type { ChatPanelView } from '../../../shared/chat/chat-panel-toggle.js';
import { CARD_TAB_WIDTH } from '../../../shared/ui/entity-card/card-tabs-width.js';

/** Правая панель карточки проекта: «О проекте» + поиск по беседе (#1846). */
export function ProjectCardChatSidePanel({
  conversation,
  panel,
  rendered,
  instantClose,
}: {
  conversation: ConversationListItem;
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
