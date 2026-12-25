// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConversationListItem } from '@nodus/contracts';

import { useProjectCardChatPanel } from './use-project-card-chat-panel.js';

/** Координация панели «О проекте», поиска и треда канала (#1846, #1842). */
afterEach(cleanup);

const CHANNEL = { id: 'conv-channel', type: 'project_channel' } as ConversationListItem;
const CHAT = { id: 'conv-chat', type: 'project_chat' } as ConversationListItem;
const GROUPS = [{ id: 'g1', tabs: ['channel', 'chat'], active: 'channel' }];

function useHarness({
  rowWidth = 900,
  initialOpen = false,
  onSetOpen,
  groups = GROUPS,
}: {
  rowWidth?: number;
  initialOpen?: boolean;
  onSetOpen?: (open: boolean) => void;
  groups?: typeof GROUPS;
}) {
  const [panelOpen, setPanelOpenState] = useState(initialOpen);
  const setPanelOpen = (open: boolean) => {
    onSetOpen?.(open);
    setPanelOpenState(open);
  };
  return useProjectCardChatPanel({
    projectId: 'p-1',
    channelConversation: CHANNEL,
    chatConversation: CHAT,
    rowWidth,
    groups,
    prefWidths: undefined,
    panelOpen,
    setPanelOpen,
    isMobile: false,
  });
}

describe('useProjectCardChatPanel (#1846)', () => {
  it('сбрасывает panelInstantClose при открытии поиска и закрытии панели после мгновенного закрытия тредом', () => {
    const onSetOpen = vi.fn();
    const { result } = renderHook(() =>
      useHarness({ rowWidth: 900, initialOpen: true, onSetOpen }),
    );

    // На ширине 900 три колонки (лента + тред + панель) не помещаются →
    // открытие треда мгновенно закрывает панель (panelInstantClose = true).
    act(() => result.current.handleChannelThreadChange('root-1'));
    expect(result.current.panelInstantClose).toBe(true);
    expect(result.current.panel.open).toBe(false);

    // Открытие поиска лупой должно сбросить panelInstantClose обратно в false.
    act(() => result.current.openSearchFor('channel'));
    expect(result.current.panelInstantClose).toBe(false);
    expect(result.current.panel.view).toBe('search');

    // Повторное открытие треда поверх standalone-поиска: закрывает поиск,
    // не дёргая лишний setPanelOpen(false) при уже закрытой базовой панели.
    onSetOpen.mockClear();
    act(() => result.current.handleChannelThreadChange('root-2'));
    expect(result.current.panelInstantClose).toBe(true);
    expect(result.current.panel.view).toBe('files');
    expect(onSetOpen).not.toHaveBeenCalled();

    // Закрытие панели через panel.close также сбрасывает panelInstantClose.
    act(() => result.current.panel.close());
    expect(result.current.panelInstantClose).toBe(false);
  });

  it('в split-режиме togglePanelFor на другой вкладке переключает владельца и открывает панель', () => {
    const splitGroups = [
      { id: 'left', tabs: ['channel'], active: 'channel' },
      { id: 'right', tabs: ['chat'], active: 'chat' },
    ];
    const { result } = renderHook(() =>
      useHarness({ rowWidth: 1400, initialOpen: false, groups: splitGroups }),
    );
    expect(result.current.activePanelTab).toBe('chat');

    act(() => result.current.togglePanelFor('channel'));
    expect(result.current.activePanelTab).toBe('channel');
    expect(result.current.activeConversation?.id).toBe('conv-channel');
    expect(result.current.panel.open).toBe(true);
    expect(result.current.panel.view).toBe('files');
  });
});
