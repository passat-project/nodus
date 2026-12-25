import { useChatPanelView } from '../../../../shared/chat/chat-panel-toggle.js';

/** Состояние панели «О чате» и поиска в карточке письма (#1846). */
export function useLetterChatPanel(
  letterId: string,
  conversationId: string | null,
  chatActive: boolean,
  panel: { panelOpen: boolean; setPanelOpen: (open: boolean) => void },
) {
  const view = useChatPanelView({
    open: panel.panelOpen,
    onOpenChange: panel.setPanelOpen,
    resetKey: `${letterId}:${chatActive ? (conversationId ?? '') : ''}`,
  });
  return {
    requested: view.visible && chatActive && Boolean(conversationId),
    sideTabsProps: {
      panelOpen: view.open && chatActive,
      searchOpen: chatActive && view.view === 'search',
      onPanelToggle: view.toggle,
      onSearchOpen: view.openSearch,
    },
    sidePanelProps: (rendered: boolean) => ({
      open: view.open && rendered,
      onClose: view.close,
      view: rendered ? view.view : ('files' as const),
      onSearchBack: view.backFromSearch,
      onOpenSearch: view.openSearch,
    }),
  };
}
