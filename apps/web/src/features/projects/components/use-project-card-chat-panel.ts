import { useCallback, useMemo, useState } from 'react';
import type { ConversationListItem } from '@nodus/contracts';

import { useChatPanelView } from '../../../shared/chat/chat-panel-toggle.js';
import type { CardTabsState } from '../../../shared/ui/entity-card/card-tabs-types.js';
import { useProjectCardChannelPanel } from './use-project-card-channel-panel.js';

/** Чат-вкладка карточки проекта, которой принадлежит правая панель. */
export type ProjectPanelChatTab = 'channel' | 'chat';

/**
 * Панель «О проекте» + поиск по беседе в карточке проекта (#1846, #1842).
 *
 * В split-режиме (когда «Канал» и «Чат» открыты одновременно) хранит выбранную
 * пользователем целевую вкладку: клик по лупе или `i` на конкретной полосе
 * переключает панель на её беседу и сбрасывает `panelInstantClose`.
 */
export function useProjectCardChatPanel({
  projectId,
  channelConversation,
  chatConversation,
  rowWidth,
  groups,
  prefWidths,
  panelOpen,
  setPanelOpen,
  isMobile,
}: {
  projectId: string;
  channelConversation: ConversationListItem | null | undefined;
  chatConversation: ConversationListItem | null | undefined;
  rowWidth: number;
  groups: CardTabsState['groups'];
  prefWidths: readonly number[] | undefined;
  panelOpen: boolean;
  setPanelOpen: (open: boolean) => void;
  isMobile: boolean;
}) {
  const [preferredTab, setPreferredTab] = useState<ProjectPanelChatTab>('chat');
  const chatActive = groups.some((group) => group.active === 'chat');
  const channelActive = groups.some((group) => group.active === 'channel');
  const hasChat = chatActive && Boolean(chatConversation);
  const hasChannel = channelActive && Boolean(channelConversation);
  const activePanelTab: ProjectPanelChatTab | null =
    hasChat && hasChannel ? preferredTab : hasChat ? 'chat' : hasChannel ? 'channel' : null;
  const activeConversation =
    activePanelTab === 'chat'
      ? (chatConversation ?? null)
      : activePanelTab === 'channel'
        ? (channelConversation ?? null)
        : null;
  const conversationId = activeConversation?.id ?? null;

  const panel = useChatPanelView({
    open: panelOpen,
    onOpenChange: setPanelOpen,
    resetKey: `${projectId}:${conversationId ?? ''}`,
  });
  const closeSearch = panel.backFromSearch;
  const setBaseOpen = useCallback(
    (open: boolean) => {
      if (!open) closeSearch();
      if (open !== panelOpen) setPanelOpen(open);
    },
    [closeSearch, panelOpen, setPanelOpen],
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

  const { clearInstantClose, toggleCardPanel } = channel;
  const closePanel = useCallback(() => {
    clearInstantClose();
    panel.close();
  }, [clearInstantClose, panel]);

  const openSearch = useCallback(() => {
    clearInstantClose();
    panel.openSearch();
  }, [clearInstantClose, panel]);

  const openSearchFor = useCallback(
    (tab: ProjectPanelChatTab) => {
      clearInstantClose();
      const targetConv = tab === 'chat' ? chatConversation : channelConversation;
      if (!targetConv) return;
      if (tab !== activePanelTab) {
        setPreferredTab(tab);
        panel.openSearchForKey(`${projectId}:${targetConv.id}`);
        return;
      }
      panel.openSearch();
    },
    [activePanelTab, channelConversation, chatConversation, clearInstantClose, panel, projectId],
  );

  const togglePanelFor = useCallback(
    (tab: ProjectPanelChatTab) => {
      if (tab !== activePanelTab) {
        clearInstantClose();
        setPreferredTab(tab);
        panel.backFromSearch();
        if (!panel.open) toggleCardPanel();
        return;
      }
      if (panel.view === 'search') {
        clearInstantClose();
        panel.backFromSearch();
        if (!panel.open) toggleCardPanel();
        return;
      }
      toggleCardPanel();
    },
    [activePanelTab, clearInstantClose, panel, toggleCardPanel],
  );

  const panelControls = useMemo(
    () => ({ ...panel, openSearch, close: closePanel }),
    [closePanel, openSearch, panel],
  );

  return {
    activePanelTab,
    activeConversation,
    panel: panelControls,
    requested: panel.visible && Boolean(conversationId),
    solved: channel.solved,
    channelThreadId: channel.channelThreadId,
    panelInstantClose: channel.panelInstantClose,
    handleChannelThreadChange: channel.handleChannelThreadChange,
    openSearchFor,
    togglePanelFor,
  };
}
