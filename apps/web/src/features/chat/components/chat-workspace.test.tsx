// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConversationListItem } from '@nodus/contracts';

vi.mock('../../../shared/auth-store.js', () => ({
  useAuthStore: (sel: (s: { user: { id: string } | null }) => unknown) =>
    sel({ user: { id: 'u-1' } }),
}));
vi.mock('../../../shared/socket/use-conv-room.js', () => ({
  useConvRoom: vi.fn(),
}));
vi.mock('../../../shared/chat/chat-side-panel.js', async () => {
  const React = await import('react');
  return {
    useChatSidePanel: () => {
      const [open, setOpen] = React.useState(false);
      return {
        open,
        toggle: () => setOpen((value) => !value),
        close: () => setOpen(false),
      };
    },
    ChatSidePanel: (props: {
      view: string;
      open: boolean;
      onClose: () => void;
      onMembersClose?: () => void;
      onSearchBack?: () => void;
    }) => (
      <div data-testid="chat-side-panel" data-view={props.view} data-open={String(props.open)}>
        <button type="button" data-testid="panel-close" onClick={props.onClose} />
        <button type="button" data-testid="members-close" onClick={props.onMembersClose} />
        <button type="button" data-testid="search-back" onClick={props.onSearchBack} />
      </div>
    ),
  };
});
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
  ConversationBar: (props: {
    panelOpen: boolean;
    onPanelToggle: () => void;
    onOpenSearch: () => void;
    onOpenMembers: () => void;
  }) => (
    <div data-testid="conversation-bar" data-panel-open={String(props.panelOpen)}>
      <button type="button" data-testid="bar-toggle" onClick={props.onPanelToggle} />
      <button type="button" data-testid="bar-search" onClick={props.onOpenSearch} />
      <button type="button" data-testid="bar-members" onClick={props.onOpenMembers} />
    </div>
  ),
}));

import { ChatWorkspace } from './chat-workspace.js';

const conversation = {
  id: 'conv-1',
  type: 'direct',
  title: null,
  membersPreview: [],
} as unknown as ConversationListItem;

function renderWorkspace() {
  render(
    <ChatWorkspace
      conversation={conversation}
      threadRootId={null}
      onOpenThread={vi.fn()}
      onCloseThread={vi.fn()}
    />,
  );
}

function click(testId: string) {
  fireEvent.click(screen.getByTestId(testId));
}

function panelState() {
  const panel = screen.getByTestId('chat-side-panel');
  return {
    view: panel.getAttribute('data-view'),
    open: panel.getAttribute('data-open') === 'true',
  };
}

/** Модульные тесты обвязки `ChatWorkspace` (#1519) и видов правой панели (#1839). */
describe('ChatWorkspace', () => {
  afterEach(() => {
    cleanup();
  });

  it('оборачивает ConversationBar и VoiceMiniPlayer в единый relative shrink-0 контейнер над лентой', () => {
    renderWorkspace();

    const bar = screen.getByTestId('conversation-bar');
    const player = screen.getByTestId('voice-mini-player');
    const pane = screen.getByTestId('conversation-pane');

    expect(bar.parentElement).toBe(player.parentElement);
    expect(bar.parentElement?.className).toContain('relative');
    expect(bar.parentElement?.className).toContain('shrink-0');
    expect(pane.parentElement?.className).toContain('z-0');
  });

  it('лупа из вида «Участники» открывает поиск по сообщениям в той же панели', () => {
    renderWorkspace();

    click('bar-members');
    expect(panelState()).toEqual({ view: 'members', open: false });

    click('bar-search');
    expect(panelState()).toEqual({ view: 'search', open: false });
  });

  it('кнопка «i» из «Участников» при свёрнутой панели открывает «О чате»', () => {
    renderWorkspace();

    click('bar-members');
    click('bar-toggle');

    expect(panelState()).toEqual({ view: 'files', open: true });
  });

  it('кнопка «i» из «Участников» поверх открытой панели сворачивает колонку', () => {
    renderWorkspace();

    click('bar-toggle');
    expect(panelState()).toEqual({ view: 'files', open: true });

    click('bar-members');
    expect(panelState()).toEqual({ view: 'members', open: true });

    click('bar-toggle');
    expect(panelState()).toEqual({ view: 'files', open: false });
  });

  it('участники поверх поиска: после закрытия участников поиск не всплывает', () => {
    renderWorkspace();

    click('bar-search');
    expect(panelState()).toEqual({ view: 'search', open: false });

    click('bar-members');
    expect(panelState()).toEqual({ view: 'members', open: false });

    click('members-close');
    expect(panelState()).toEqual({ view: 'files', open: false });
  });

  it('участники поверх поиска при открытой панели возвращают к «О чате», а не к поиску', () => {
    renderWorkspace();

    click('bar-toggle');
    click('bar-search');
    expect(panelState()).toEqual({ view: 'search', open: true });

    click('bar-members');
    click('members-close');
    expect(panelState()).toEqual({ view: 'files', open: true });
  });

  it('«Назад» из поиска поверх открытой панели возвращает «О чате»', () => {
    renderWorkspace();

    click('bar-toggle');
    click('bar-search');
    click('search-back');

    expect(panelState()).toEqual({ view: 'files', open: true });
  });

  it('крестик закрывает колонку из поиска', () => {
    renderWorkspace();

    click('bar-search');
    click('panel-close');

    expect(panelState()).toEqual({ view: 'files', open: false });
  });
});
