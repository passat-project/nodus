// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConversationListItem } from '@nodus/contracts';

vi.mock('../../../shared/auth-store.js', () => ({
  useAuthStore: (sel: (s: { user: { id: string } | null }) => unknown) =>
    sel({ user: { id: 'u-1' } }),
}));
vi.mock('../../../shared/socket/use-conv-room.js', () => ({
  useConvRoom: vi.fn(),
}));
vi.mock('../../../shared/chat/chat-side-panel.js', () => ({
  useChatSidePanel: () => ({ open: false, toggle: vi.fn(), close: vi.fn() }),
  ChatSidePanel: () => null,
}));
vi.mock('../../../shared/chat/conversation-members.js', () => ({
  AddMembersDialog: () => null,
}));
vi.mock('../../../shared/chat/channel-view.js', () => ({
  ChannelView: () => <div data-testid="channel-view" />,
}));
vi.mock('../../../shared/chat/conversation-pane.js', () => ({
  ConversationPane: () => <div data-testid="conversation-pane" />,
}));
vi.mock('../../../shared/chat/notes-pane.js', () => ({
  NotesPane: () => null,
}));
vi.mock('../../../shared/chat/notes-source-window.js', () => ({
  NotesSourceWindow: () => null,
}));
vi.mock('../../../shared/chat/voice/voice-mini-player.js', () => ({
  VoiceMiniPlayer: () => <div data-testid="voice-mini-player" />,
}));
vi.mock('./conversation-bar.js', () => ({
  ConversationBar: () => <div data-testid="conversation-bar" />,
}));

import { ChatWorkspace } from './chat-workspace.js';

/** Модульный тест обвязки `ChatWorkspace` (#1519). */
describe('ChatWorkspace', () => {
  afterEach(() => {
    cleanup();
  });

  it('оборачивает ConversationBar и VoiceMiniPlayer в единый relative shrink-0 контейнер над лентой', () => {
    const conversation = {
      id: 'conv-1',
      type: 'direct',
      title: null,
      membersPreview: [],
    } as unknown as ConversationListItem;

    render(
      <ChatWorkspace
        conversation={conversation}
        threadRootId={null}
        onOpenThread={vi.fn()}
        onCloseThread={vi.fn()}
      />,
    );

    const bar = screen.getByTestId('conversation-bar');
    const player = screen.getByTestId('voice-mini-player');
    const pane = screen.getByTestId('conversation-pane');

    expect(bar.parentElement).toBe(player.parentElement);
    expect(bar.parentElement?.className).toContain('relative');
    expect(bar.parentElement?.className).toContain('shrink-0');
    expect(pane.parentElement?.className).toContain('z-0');
  });
});
