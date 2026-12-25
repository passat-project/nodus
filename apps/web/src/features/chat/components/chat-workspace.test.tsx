// @vitest-environment jsdom
import { useState, type ReactNode } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationListItem } from '@nodus/contracts';

const h = vi.hoisted(() => ({ hostW: 1400, mobile: false }));

vi.mock('../../../shared/auth-store.js', () => ({
  useAuthStore: (sel: (s: { user: { id: string } | null }) => unknown) =>
    sel({ user: { id: 'u-1' } }),
}));
vi.mock('../../../shared/ui/use-element-fits.js', () => ({
  useElementFits: (_ref: unknown, fits: (width: number) => boolean) => fits(h.hostW),
}));
vi.mock('../../../shared/lib/use-mobile.js', () => ({
  useIsMobile: () => h.mobile,
  isMobileViewport: () => h.mobile,
}));
vi.mock('../../../shared/socket/use-conv-room.js', () => ({
  useConvRoom: vi.fn(),
}));
vi.mock('../../../shared/chat/chat-side-panel.js', async () => {
  const React = await import('react');
  const { useChatPanelView } = await import('../../../shared/chat/chat-panel-toggle.js');
  return {
    CHAT_PANEL_W: 375,
    useChatSidePanel: (resetKey?: string | number | null) => {
      const [open, setOpen] = React.useState(false);
      return useChatPanelView({ open, onOpenChange: setOpen, resetKey });
    },
    ChatSidePanel: (props: {
      view: string;
      open: boolean;
      instantClose?: boolean;
      onClose: () => void;
      onMembersClose?: () => void;
      onSearchBack?: () => void;
    }) => (
      <div
        data-testid="chat-side-panel"
        data-view={props.view}
        data-open={String(props.open)}
        data-instant={String(Boolean(props.instantClose))}
      >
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
  ChannelView: ({
    header,
    threadRootId,
    onOpenThread,
  }: {
    header?: ReactNode;
    threadRootId: string | null;
    onOpenThread: (rootId: string) => void;
  }) => (
    <div>
      {header}
      <div data-testid="channel-view" data-thread={threadRootId ?? ''}>
        <button
          type="button"
          data-testid="channel-open-thread"
          onClick={() => onOpenThread('root-1')}
        />
      </div>
    </div>
  ),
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

const channelConversation = {
  id: 'conv-ch',
  type: 'project_channel',
  title: 'Канал',
  membersPreview: [],
} as unknown as ConversationListItem;

function ThreadHost() {
  const [thread, setThread] = useState<string | null>(null);
  return (
    <ChatWorkspace
      conversation={channelConversation}
      threadRootId={thread}
      onOpenThread={setThread}
      onCloseThread={() => setThread(null)}
    />
  );
}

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

/** Модульные тесты обвязки `ChatWorkspace` (#1519), видов правой панели (#1839)
 *  и правила «три колонки, если помещается» (#1842). */
describe('ChatWorkspace', () => {
  beforeEach(() => {
    h.hostW = 1400;
    h.mobile = false;
  });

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

  it('широкий хост: тред и панель открыты одновременно', () => {
    h.hostW = 1400;
    render(<ThreadHost />);

    click('channel-open-thread');
    click('bar-toggle');

    expect(panelState()).toEqual({ view: 'files', open: true });
    expect(screen.getByTestId('channel-view').getAttribute('data-thread')).toBe('root-1');
  });

  it('средний хост: открытие панели закрывает тред', () => {
    h.hostW = 1000;
    render(<ThreadHost />);

    click('channel-open-thread');
    click('bar-toggle');

    expect(panelState()).toEqual({ view: 'files', open: true });
    expect(screen.getByTestId('channel-view').getAttribute('data-thread')).toBe('');
  });

  it('средний хост: открытие треда закрывает панель мгновенно', () => {
    h.hostW = 1000;
    render(<ThreadHost />);

    click('bar-toggle');
    click('channel-open-thread');

    expect(panelState()).toEqual({ view: 'files', open: false });
    expect(screen.getByTestId('chat-side-panel').getAttribute('data-instant')).toBe('true');
    expect(screen.getByTestId('channel-view').getAttribute('data-thread')).toBe('root-1');
  });

  it('поиск и участники подчиняются правилу среднего хоста', () => {
    h.hostW = 1000;
    render(<ThreadHost />);

    click('channel-open-thread');
    click('bar-search');
    expect(panelState()).toEqual({ view: 'search', open: false });
    expect(screen.getByTestId('channel-view').getAttribute('data-thread')).toBe('');

    click('panel-close');
    click('channel-open-thread');
    click('bar-members');
    expect(panelState()).toEqual({ view: 'members', open: false });
    expect(screen.getByTestId('channel-view').getAttribute('data-thread')).toBe('');
  });

  it('сужение окна закрывает тред, оставляя панель', () => {
    h.hostW = 1400;
    const view = render(<ThreadHost />);
    click('channel-open-thread');
    click('bar-toggle');
    expect(screen.getByTestId('channel-view').getAttribute('data-thread')).toBe('root-1');

    h.hostW = 1000;
    view.rerender(<ThreadHost />);

    expect(panelState()).toEqual({ view: 'files', open: true });
    expect(screen.getByTestId('channel-view').getAttribute('data-thread')).toBe('');
  });

  it('мобильный оверлей не подчиняется правилу ширины (#1842)', () => {
    h.hostW = 400;
    h.mobile = true;
    render(<ThreadHost />);

    click('bar-toggle');
    click('channel-open-thread');

    expect(panelState()).toEqual({ view: 'files', open: true });
    expect(screen.getByTestId('channel-view').getAttribute('data-thread')).toBe('root-1');
  });
});
