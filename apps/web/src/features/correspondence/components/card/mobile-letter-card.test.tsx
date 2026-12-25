// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type ConversationListItem, type LetterDetail } from '@nodus/contracts';

vi.mock('../../../../shared/chat/chat-side-panel.js', async () => {
  const { useChatPanelView } = await import('../../../../shared/chat/chat-panel-toggle.js');
  return {
    useChatPanelView,
    ChatPanelToggle: ({ open, onToggle }: { open?: boolean; onToggle: () => void }) => (
      <button type="button" aria-pressed={open} onClick={onToggle}>
        toggle-chat-info
      </button>
    ),
    ChatSidePanel: ({
      open,
      view = 'files',
      onClose,
      onOpenSearch,
      onSearchBack,
    }: {
      open: boolean;
      view?: 'files' | 'search';
      onClose: () => void;
      onOpenSearch?: () => void;
      onSearchBack?: () => void;
    }) =>
      open || view === 'search' ? (
        <div data-testid="chat-side-panel" data-view={view}>
          {view === 'files' && onOpenSearch ? (
            <button type="button" onClick={onOpenSearch}>
              search-row
            </button>
          ) : null}
          {view === 'search' && onSearchBack ? (
            <button type="button" onClick={onSearchBack}>
              search-back
            </button>
          ) : null}
          <button type="button" onClick={onClose}>
            close-chat-info
          </button>
        </div>
      ) : null,
  };
});
vi.mock('../../../../shared/chat/tab-unread-badge.js', () => ({
  TabUnreadBadge: ({ count }: { count: number }) => <span data-testid="unread">{count}</span>,
}));
vi.mock('../letter-body-view.js', () => ({
  LetterBodyView: ({ attachmentId }: { attachmentId?: string }) => (
    <div data-testid="letter-body" data-att={attachmentId ?? ''} />
  ),
}));
vi.mock('./letter-action-bar.js', () => ({
  LetterActionBar: () => <div data-testid="letter-action-bar" />,
}));
vi.mock('./letter-resolution-block.js', () => ({ LetterResolutionBlock: () => null }));
vi.mock('./letter-fields-board.js', () => ({ LetterFieldsBoard: () => null }));
vi.mock('./letter-attributes.js', () => ({ LetterAttributes: () => null }));
vi.mock('./letter-attached-refs.js', () => ({ LetterAttachedRefsBlock: () => null }));
vi.mock('./letter-files-block.js', () => ({
  LetterFilesBlock: ({ onOpen }: { onOpen: (id: string) => void }) => (
    <button type="button" onClick={() => onOpen('att-1')}>
      open-att
    </button>
  ),
}));
vi.mock('./letter-side-tabs.js', () => ({
  LetterChatTab: ({ onJoin }: { onJoin: () => void }) => (
    <div data-testid="letter-chat">
      <button type="button" onClick={onJoin}>
        join-chat
      </button>
    </div>
  ),
}));
vi.mock('./letter-history.js', () => ({
  LetterHistory: () => <div data-testid="letter-history" />,
}));
vi.mock('./letter-relations-drawer.js', () => ({
  LetterRelationsDrawer: ({
    onNavigate,
    onClose,
  }: {
    onNavigate: (id: string) => void;
    onClose: () => void;
  }) => (
    <div data-testid="letter-relations">
      <button type="button" onClick={() => onNavigate('l-2')}>
        nav-letter
      </button>
      <button type="button" onClick={onClose}>
        close-relations
      </button>
    </div>
  ),
}));

import { MobileLetterCard } from './mobile-letter-card.js';

const mockLetter = {
  id: 'l-1',
  canManageRelations: true,
  attachments: [{ id: 'att-1', name: 'Приложение.pdf' }],
} as unknown as LetterDetail;

const mockConversation = {
  id: 'conv-1',
  unreadCount: 4,
} as unknown as ConversationListItem;

/** Тесты мобильной карточки письма (#1283). */
describe('MobileLetterCard', () => {
  afterEach(cleanup);

  it('переключает вкладки, открывает вложение, чат-панель и дерево связей', () => {
    const onJoin = vi.fn();
    const branch = {
      open: false,
      rootId: 'l-1',
      canBack: false,
      toggle: vi.fn(),
      back: vi.fn(),
      navigate: vi.fn(),
      close: vi.fn(),
    };

    const { rerender } = render(
      <MobileLetterCard
        letter={mockLetter}
        conversation={mockConversation}
        joining={false}
        onJoin={onJoin}
        onInvite={vi.fn()}
        onDeleteSpam={vi.fn()}
        branch={branch}
      />,
    );

    expect(screen.getByTestId('letter-body')).toBeTruthy();
    expect(screen.getByTestId('letter-action-bar')).toBeTruthy();
    expect(screen.getByTestId('unread').textContent).toBe('4');

    // Открытие вложения со вкладки «Реквизиты» возвращает на «Письмо» с полосой возврата
    fireEvent.click(screen.getByRole('tab', { name: ui.mobile.card.letterTabDetails }));
    fireEvent.click(screen.getByRole('button', { name: 'open-att' }));
    expect(screen.getByTestId('letter-body').getAttribute('data-att')).toBe('att-1');
    expect(screen.getByText('Приложение.pdf')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: ui.mobile.card.letterTabBody }));
    expect(screen.getByTestId('letter-body').getAttribute('data-att')).toBe('');

    // Вкладка «Чат»: нижний бар скрыт, открывается панель «О беседе» и работает onJoin
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(ui.mobile.card.letterTabChat) }));
    expect(screen.getByTestId('letter-chat')).toBeTruthy();
    expect(screen.queryByTestId('letter-action-bar')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'join-chat' }));
    expect(onJoin).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'toggle-chat-info' }));
    expect(screen.getByTestId('chat-side-panel')).toBeTruthy();
    expect(screen.getByTestId('chat-side-panel').getAttribute('data-view')).toBe('files');
    fireEvent.click(screen.getByRole('button', { name: 'search-row' }));
    expect(screen.getByTestId('chat-side-panel').getAttribute('data-view')).toBe('search');
    fireEvent.click(screen.getByRole('button', { name: 'search-back' }));
    expect(screen.getByTestId('chat-side-panel').getAttribute('data-view')).toBe('files');
    fireEvent.click(screen.getByRole('button', { name: 'search-row' }));
    fireEvent.click(screen.getByRole('button', { name: 'close-chat-info' }));
    expect(screen.queryByTestId('chat-side-panel')).toBeNull();

    // Вкладка «История»
    fireEvent.click(screen.getByRole('tab', { name: ui.mobile.card.letterTabHistory }));
    expect(screen.getByTestId('letter-history')).toBeTruthy();

    // Открытое дерево связей и переход по нему
    rerender(
      <MobileLetterCard
        letter={mockLetter}
        conversation={mockConversation}
        joining={false}
        onJoin={onJoin}
        onInvite={vi.fn()}
        onDeleteSpam={vi.fn()}
        branch={{ ...branch, open: true }}
      />,
    );
    expect(screen.getByTestId('letter-relations')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'nav-letter' }));
    expect(branch.navigate).toHaveBeenCalledWith('l-2');
    expect(branch.close).toHaveBeenCalledTimes(1);
  });
});
