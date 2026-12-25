// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type LetterDetail } from '@nodus/contracts';

import { initialTabs, type LetterTabsState } from '../../lib/letter-tabs.js';
import { createCardTabsState } from '../../../../shared/ui/entity-card/card-tabs-model.js';
import { LetterSideTabs } from './letter-side-tabs.js';

const letterConv = vi.hoisted(() => ({
  data: { id: 'conv-1', unreadCount: 0 } as { id: string; unreadCount: number } | undefined,
}));

/** Чат и просмотр документа в этом тесте не рендерим: проверяем полосу и тоггл. */
vi.mock('../../../../shared/chat/chat-queries.js', () => ({
  useLetterConversation: () => ({ data: letterConv.data }),
}));
vi.mock('../../../../shared/chat/conversation-pane.js', () => ({
  ConversationPane: () => <div>лента</div>,
}));
vi.mock('../letter-body-view.js', () => ({
  LetterBodyView: () => <div>документ</div>,
}));

const LETTER = {
  id: 'letter-1',
  typeId: 'type-1',
  direction: 'incoming',
  attachments: [],
  body: { kind: 'none' },
  access: { isParticipant: true, canJoin: false },
} as unknown as LetterDetail;

const tabs: LetterTabsState = { ...initialTabs('chat'), visited: ['body', 'chat'] };
const stateFor = (active: string) =>
  createCardTabsState([{ id: 'area-1', tabs: ['body', 'chat'], active }], {
    visited: ['body', 'chat'],
  });
const baseProps = {
  letter: LETTER,
  tabs,
  joining: false,
  panelOpen: false,
  searchOpen: false,
  groupW: [600],
  collapsedGroupId: null,
  onStateChange: vi.fn(),
  onGroupWidthsChange: vi.fn(),
  onActivate: vi.fn(),
  onClose: vi.fn(),
  onJoin: vi.fn(),
  onPanelToggle: vi.fn(),
  onSearchOpen: vi.fn(),
};

afterEach(() => {
  cleanup();
  letterConv.data = { id: 'conv-1', unreadCount: 0 };
});

describe('карточка письма — панель беседы как в мессенджере (#55)', () => {
  it('на вкладке «Чат» есть тоггл панели, на «Письме» — нет', () => {
    const { rerender } = render(<LetterSideTabs {...baseProps} state={stateFor('chat')} />);
    expect(screen.queryByRole('button', { name: 'Панель беседы' })).not.toBeNull();

    rerender(<LetterSideTabs {...baseProps} state={stateFor('body')} />);
    expect(screen.queryByRole('button', { name: 'Панель беседы' })).toBeNull();
  });

  it('клик по тогглу открывает панель (состояние у карточки)', () => {
    const onPanelToggle = vi.fn();
    render(
      <LetterSideTabs {...baseProps} state={stateFor('chat')} onPanelToggle={onPanelToggle} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Панель беседы' }));
    expect(onPanelToggle).toHaveBeenCalledTimes(1);
  });

  it('лупа поиска есть только на вкладке «Чат» и открывает поиск', () => {
    const onSearchOpen = vi.fn();
    const { rerender } = render(
      <LetterSideTabs
        {...baseProps}
        state={stateFor('chat')}
        searchOpen
        onSearchOpen={onSearchOpen}
      />,
    );
    const search = screen.getByRole('button', { name: ui.chat.searchMessages });
    expect(search.className).toContain('text-foreground');
    fireEvent.click(search);
    expect(onSearchOpen).toHaveBeenCalledTimes(1);

    rerender(<LetterSideTabs {...baseProps} state={stateFor('body')} />);
    expect(screen.queryByRole('button', { name: ui.chat.searchMessages })).toBeNull();
  });

  it('у не-участника беседы письма (conversation = undefined) нет лупы и тоггла панели', () => {
    letterConv.data = undefined;
    render(<LetterSideTabs {...baseProps} state={stateFor('chat')} />);
    expect(screen.queryByRole('button', { name: ui.chat.searchMessages })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Панель беседы' })).toBeNull();
  });
});
