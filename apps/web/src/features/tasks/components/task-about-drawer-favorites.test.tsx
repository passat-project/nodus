// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FavoriteCard, TaskDetail } from '@nodus/contracts';

const h = vi.hoisted(() => ({
  favoritesCount: 2,
  jumpRequest: vi.fn(),
  stageConv: vi.fn(),
  stageThread: vi.fn(),
  openCard: vi.fn(),
  openFavorites: vi.fn(),
}));

vi.mock('../../../shared/chat/vault-api.js', () => ({
  useConversationFavoritesCount: () => h.favoritesCount,
}));
vi.mock('../../../shared/chat/chat-queries.js', () => ({
  useTaskConversation: () => ({ data: { id: 'c-task', membersCount: 2, muted: false } }),
}));
vi.mock('../../../shared/chat/chat-profile-pane.js', () => ({
  ChatProfilePane: ({
    favoritesCount,
    onOpenFavorites,
  }: {
    favoritesCount?: number;
    onOpenFavorites?: () => void;
  }) => (
    <button type="button" onClick={onOpenFavorites}>
      fav:{favoritesCount}
    </button>
  ),
}));
vi.mock('../../../shared/chat/chat-favorites-window-lazy.js', () => ({
  ChatFavoritesWindowLazy: ({
    open,
    onJump,
  }: {
    open: boolean;
    onJump?: (card: FavoriteCard) => void;
  }) => (
    <div data-testid="fav-win" data-open={String(open)}>
      <button
        type="button"
        onClick={() =>
          onJump?.({
            messageId: 'm-1',
            conversationId: 'c-task',
            threadRootId: null,
          } as FavoriteCard)
        }
      >
        jump-msg
      </button>
      <button
        type="button"
        onClick={() =>
          onJump?.({
            messageId: 'm-2',
            conversationId: 'c-task',
            threadRootId: 'm-root',
          } as FavoriteCard)
        }
      >
        jump-thread
      </button>
    </div>
  ),
}));
vi.mock('../../../shared/chat/vault-window.js', () => ({ VaultWindow: () => null }));
vi.mock('../../../shared/chat/backlinks-window.js', () => ({ BacklinksWindow: () => null }));
vi.mock('../../../shared/chat/conversation-members.js', () => ({
  ConversationMembersPanel: () => null,
}));
vi.mock('../../../shared/chat/jump-store.js', () => ({
  useJumpStore: { getState: () => ({ request: h.jumpRequest }) },
}));
vi.mock('../../../shared/chat/messenger-nav.js', () => ({
  stageMessengerConversation: h.stageConv,
  stageMessengerThread: h.stageThread,
}));
vi.mock('../../../shared/lib/card-bridge.js', () => ({ openCardViaBridge: h.openCard }));
vi.mock('../api/task-history-query.js', () => ({
  useTaskHistory: () => ({ data: { pages: [] }, hasNextPage: false, isFetchingNextPage: false }),
}));

import { TaskAboutDrawer } from './task-about-drawer.js';

const taskA = {
  id: 't-1',
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
  attachments: [],
} as unknown as TaskDetail;

const taskB = { ...taskA, id: 't-2' } as TaskDetail;

beforeEach(() => {
  h.favoritesCount = 2;
  h.jumpRequest.mockClear();
  h.stageConv.mockClear();
  h.stageThread.mockClear();
  h.openCard.mockClear();
});

afterEach(cleanup);

describe('TaskAboutDrawer — избранное задачи (#1691)', () => {
  it('открывает окно, сбрасывает при смене задачи и маршрутизирует переходы', () => {
    const onJumpToChat = vi.fn();
    const { rerender } = render(
      <TaskAboutDrawer task={taskA} open onJumpToChat={onJumpToChat} onClose={vi.fn()} />,
    );

    expect(screen.getByText('fav:2')).toBeTruthy();
    fireEvent.click(screen.getByText('fav:2'));
    expect(screen.getByTestId('fav-win').dataset.open).toBe('true');

    fireEvent.click(screen.getByText('jump-msg'));
    expect(h.jumpRequest).toHaveBeenCalledWith('c-task', 'm-1', null);
    expect(onJumpToChat).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText('jump-thread'));
    expect(h.stageConv).toHaveBeenCalledWith('c-task');
    expect(h.stageThread).toHaveBeenCalledWith('c-task', 'm-root');
    expect(h.openCard).toHaveBeenCalledWith({ kind: 'messenger', id: 'c-task' });

    rerender(<TaskAboutDrawer task={taskB} open onJumpToChat={onJumpToChat} onClose={vi.fn()} />);
    expect(screen.getByTestId('fav-win').dataset.open).toBe('false');
  });

  it('при отсутствии onJumpToChat открывает карточку мессенджера', () => {
    render(<TaskAboutDrawer task={taskA} open onClose={vi.fn()} />);
    fireEvent.click(screen.getByText('jump-msg'));
    expect(h.openCard).toHaveBeenCalledWith({ kind: 'messenger', id: 'c-task' });
  });
});
