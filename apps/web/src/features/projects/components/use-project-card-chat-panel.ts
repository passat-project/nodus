import { useCallback } from 'react';

import { useChatPanelView } from '../../../shared/chat/chat-panel-toggle.js';
import type { CardTabsState } from '../../../shared/ui/entity-card/card-tabs-types.js';
import { useProjectCardChannelPanel } from './use-project-card-channel-panel.js';

/** Панель «О проекте» + поиск по беседе в карточке проекта (#1846, #1842). */
export function useProjectCardChatPanel({
  projectId,
  conversationId,
  rowWidth,
  groups,
  prefWidths,
  panelOpen,
  setPanelOpen,
  isMobile,
}: {
  projectId: string;
  conversationId: string | null;
  rowWidth: number;
  groups: CardTabsState['groups'];
  prefWidths: readonly number[] | undefined;
  panelOpen: boolean;
  setPanelOpen: (open: boolean) => void;
  isMobile: boolean;
}) {
  const panel = useChatPanelView({
    open: panelOpen,
    onOpenChange: setPanelOpen,
    resetKey: `${projectId}:${conversationId ?? ''}`,
  });
  const closeSearch = panel.backFromSearch;
  const setBaseOpen = useCallback(
    (open: boolean) => {
      if (!open) closeSearch();
      setPanelOpen(open);
    },
    [closeSearch, setPanelOpen],
  );
  const channel = useProjectCardChannelPanel({
    rowWidth,
    groups,
    prefWidths,
    panelRequested: panel.visible && Boolean(conversationId),
    panelOpen: panel.open,
    setPanelOpen: setBaseOpen,
    isMobile,
  });

  function togglePanel() {
    if (panel.view === 'search') {
      panel.backFromSearch();
      if (!panel.open) channel.toggleCardPanel();
      return;
    }
    channel.toggleCardPanel();
  }

  return {
    panel,
    requested: panel.visible && Boolean(conversationId),
    solved: channel.solved,
    channelThreadId: channel.channelThreadId,
    panelInstantClose: channel.panelInstantClose,
    handleChannelThreadChange: channel.handleChannelThreadChange,
    togglePanel,
  };
}
