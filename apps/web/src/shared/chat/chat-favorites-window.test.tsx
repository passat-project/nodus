// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FavoriteCard } from '@nodus/contracts';

const h = vi.hoisted(() => ({
  cards: [] as FavoriteCard[],
  isError: false,
  hasNextPage: false,
  isFetchingNextPage: false,
  fetchNextPage: vi.fn(),
  jump: vi.fn(),
  removeMutate: vi.fn(),
  updateMutate: vi.fn(),
  openConversation: vi.fn(),
  hasNav: true,
  jumpRequest: vi.fn(),
  stageConv: vi.fn(),
  stageThread: vi.fn(),
  openCard: vi.fn(),
  notesId: 'c-notes' as string | null,
}));

vi.mock('./favorites-api.js', () => ({
  useFavorites: () => ({
    data: { pages: [{ items: h.cards, nextCursor: h.hasNextPage ? 'next' : null }] },
    isLoading: false,
    isError: h.isError,
    hasNextPage: h.hasNextPage,
    isFetchingNextPage: h.isFetchingNextPage,
    fetchNextPage: h.fetchNextPage,
  }),
  useNotesConversationId: () => h.notesId,
  useRemoveFavorite: () => ({ mutate: h.removeMutate, isPending: false }),
  useUpdateFavorite: () => ({ mutate: h.updateMutate, isPending: false }),
}));

vi.mock('./use-vault-jump.js', () => ({
  useVaultJump: () => h.jump,
}));

vi.mock('./chat-host.js', () => ({
  useChatHostNavigation: () => (h.hasNav ? { openConversation: h.openConversation } : null),
}));

vi.mock('./jump-store.js', () => ({
  useJumpStore: { getState: () => ({ request: h.jumpRequest }) },
}));

vi.mock('./messenger-nav.js', () => ({
  stageMessengerConversation: h.stageConv,
  stageMessengerThread: h.stageThread,
}));

vi.mock('../lib/card-bridge.js', () => ({
  openCardViaBridge: h.openCard,
  replaceTopMessengerCard: () => false,
}));

vi.mock('../ui/use-frame-ready.js', () => ({
  useFrameReady: () => true,
}));

vi.mock('../views/use-infinite-sentinel.js', () => ({
  useInfiniteSentinel: vi.fn(),
}));

import { ChatFavoritesWindow } from './chat-favorites-window.js';

function makeCard(overrides: Partial<FavoriteCard> & { messageId: string }): FavoriteCard {
  return {
    conversationId: 'c-direct',
    conversationTitle: 'Анна Петрова',
    conversationType: 'direct',
    threadRootId: null,
    author: {
      id: 'u-1',
      displayName: 'Петрова Анна Сергеевна',
      avatarUrl: null,
    },
    text: 'Договорились сдать раздел КР в пятницу',
    textFormat: 'plain',
    attachments: [],
    editedAt: null,
    deletedAt: null,
    urgent: false,
    obliterated: false,
    createdAt: '2026-12-18T10:15:00.000Z',
    labels: [],
    favoritedAt: '2026-12-18T10:20:00.000Z',
    ...overrides,
  };
}

beforeEach(() => {
  h.cards = [
    makeCard({
      messageId: 'm-1',
      text: 'Смета по фундаменту утверждена',
      labels: ['⭐', '✅'],
      createdAt: '2026-12-18T12:00:00.000Z',
    }),
    makeCard({
      messageId: 'm-2',
      text: 'Реквизиты подрядчика для договора',
      labels: ['💡'],
      threadRootId: 'm-root',
      createdAt: '2026-12-17T09:30:00.000Z',
    }),
  ];
  h.isError = false;
  h.hasNextPage = false;
  h.isFetchingNextPage = false;
  h.fetchNextPage.mockClear();
  h.jump.mockClear();
  h.removeMutate.mockClear();
  h.updateMutate.mockClear();
  h.openConversation.mockClear();
  h.hasNav = true;
  h.jumpRequest.mockClear();
  h.stageConv.mockClear();
  h.stageThread.mockClear();
  h.openCard.mockClear();
});

afterEach(cleanup);

describe('ChatFavoritesWindow', () => {
  it('показывает карточки беседы, фильтрует по метке и прыгает к сообщению', () => {
    render(<ChatFavoritesWindow conversationId="c-direct" open onClose={vi.fn()} />);

    expect(screen.getByText('Смета по фундаменту утверждена')).toBeTruthy();
    expect(screen.getByText('Реквизиты подрядчика для договора')).toBeTruthy();
    expect(screen.getByText('в обсуждении')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '💡 (1)' }));
    expect(screen.queryByText('Смета по фундаменту утверждена')).toBeNull();
    expect(screen.getByText('Реквизиты подрядчика для договора')).toBeTruthy();

    fireEvent.click(screen.getByText('Реквизиты подрядчика для договора'));
    expect(h.jump).toHaveBeenCalledWith('c-direct', 'm-2', 'm-root');
  });

  it('снимает звезду и открывает общий чат «Избранное»', () => {
    render(<ChatFavoritesWindow conversationId="c-direct" open onClose={vi.fn()} />);

    const unfavoriteButtons = screen.getAllByRole('button', { name: 'Убрать из избранного' });
    fireEvent.click(unfavoriteButtons[0]!);
    expect(h.removeMutate).toHaveBeenCalledWith('m-1');

    fireEvent.click(screen.getByRole('button', { name: 'Открыть в «Избранном»' }));
    expect(h.openConversation).toHaveBeenCalledWith('c-notes', null);
  });

  it('показывает пустое состояние, когда закладок нет', () => {
    h.cards = [];
    render(<ChatFavoritesWindow conversationId="c-direct" open onClose={vi.fn()} />);
    expect(screen.getByText('В этом чате пока нет избранного')).toBeTruthy();
  });

  it('показывает ошибку загрузки при isError вместо пустого состояния', () => {
    h.cards = [];
    h.isError = true;
    render(<ChatFavoritesWindow conversationId="c-direct" open onClose={vi.fn()} />);
    expect(screen.getByText('Не удалось загрузить — обновите страницу')).toBeTruthy();
  });

  it('передаёт переход в onJump, если хост задал собственный обработчик', () => {
    const onJump = vi.fn();
    render(
      <ChatFavoritesWindow conversationId="c-direct" open onClose={vi.fn()} onJump={onJump} />,
    );
    fireEvent.click(screen.getByText('Смета по фундаменту утверждена'));
    expect(onJump).toHaveBeenCalledTimes(1);
    expect(h.jump).not.toHaveBeenCalled();
  });

  it('уступает Escape верхнему слайдеру [role="dialog"]', () => {
    const onClose = vi.fn();
    render(
      <div>
        <div role="dialog" data-testid="lower">
          <ChatFavoritesWindow conversationId="c-direct" open onClose={onClose} />
        </div>
        <div role="dialog" data-testid="upper" />
      </div>,
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('при активном фильтре по метке показывает кнопку «Показать ещё» вместо автодогрузки', () => {
    h.hasNextPage = true;
    render(<ChatFavoritesWindow conversationId="c-direct" open onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '💡 (1)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Показать ещё' }));
    expect(h.fetchNextPage).toHaveBeenCalledTimes(1);
  });

  it('вне мессенджера (!nav) открывает карточку мессенджера с тредом и вызывает onAfterJump', () => {
    h.hasNav = false;
    const onAfterJump = vi.fn();
    render(
      <ChatFavoritesWindow
        conversationId="c-direct"
        open
        onClose={vi.fn()}
        onAfterJump={onAfterJump}
      />,
    );
    fireEvent.click(screen.getByText('Реквизиты подрядчика для договора'));
    expect(h.jumpRequest).toHaveBeenCalledWith('c-direct', 'm-2', 'm-root');
    expect(h.stageConv).toHaveBeenCalledWith('c-direct');
    expect(h.stageThread).toHaveBeenCalledWith('c-direct', 'm-root');
    expect(h.openCard).toHaveBeenCalledWith({ kind: 'messenger', id: 'c-direct' });
    expect(onAfterJump).toHaveBeenCalledTimes(1);
  });
});
