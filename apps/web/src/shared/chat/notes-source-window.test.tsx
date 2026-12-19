// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConversationListItem, FavoriteSources } from '@nodus/contracts';

import { NotesSourceWindow } from './notes-source-window.js';

const mockConversations = vi.fn<() => { data?: { items: ConversationListItem[] } }>();
const mockSources = vi.fn<(enabled?: boolean) => { data?: FavoriteSources }>();

vi.mock('../auth-store.js', () => ({
  useAuthStore: (selector: (s: { user: { id: string } | null }) => unknown) =>
    selector({ user: { id: 'me-1' } }),
}));

vi.mock('./chat-queries.js', () => ({
  useConversations: () => mockConversations(),
  useConversationMessages: () => ({ data: { items: [] }, isLoading: false }),
}));

vi.mock('./vault-api.js', () => ({
  useFavoriteSources: (enabled?: boolean) => mockSources(enabled),
}));

vi.mock('./favorites-api.js', () => ({
  useFavorites: () => ({ data: { pages: [] }, isLoading: false }),
  useRemoveFavorite: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock('../ui/use-frame-ready.js', () => ({
  useFrameReady: () => true,
}));

vi.mock('./chat-media-lightbox-host.js', () => ({
  StaticMessagesGalleryProvider: ({ children }: { children: unknown }) => children,
}));

/**
 * Тесты заголовка окна-источника «Избранного» (#1678):
 * имя личного чата без отчества и ленивый запрос источников (`enabled`).
 */
describe('NotesSourceWindow (#1678)', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('не запрашивает источники, когда окно закрыто', () => {
    mockConversations.mockReturnValue({ data: { items: [] } });
    mockSources.mockReturnValue({ data: undefined });

    render(<NotesSourceWindow conversationId="notes-1" source={null} onClose={vi.fn()} />);

    expect(mockSources).toHaveBeenCalledWith(false);
  });

  it('показывает имя собеседника без отчества из списка и из серверного source.title', () => {
    mockConversations.mockReturnValue({
      data: {
        items: [
          {
            id: 'dm-1',
            type: 'direct',
            title: null,
            avatarUrl: null,
            lastMessageAt: '2026-12-19T10:00:00.000Z',
            lastMessage: null,
            unreadCount: 0,
            muted: false,
            pinned: false,
            membersCount: 2,
            membersPreview: [
              { id: 'peer-1', displayName: 'Смирнова Анна Петровна', avatarUrl: null },
            ],
          } as unknown as ConversationListItem,
        ],
      },
    });
    mockSources.mockReturnValue({
      data: {
        notes: { count: 0, lastAt: null },
        counts: { image: 0, video: 0, audio: 0, document: 0, link: 0 },
        sources: [
          {
            conversationId: 'dm-2',
            title: 'Ковалёв Дмитрий Сергеевич',
            conversationType: 'direct',
            lastFavoritedAt: '2026-12-19T10:00:00.000Z',
            count: 1,
          },
        ],
      },
    });

    const { rerender } = render(
      <NotesSourceWindow conversationId="notes-1" source="dm-1" onClose={vi.fn()} />,
    );
    expect(mockSources).toHaveBeenCalledWith(true);
    expect(screen.getByText('Смирнова Анна')).toBeTruthy();

    rerender(<NotesSourceWindow conversationId="notes-1" source="dm-2" onClose={vi.fn()} />);
    expect(screen.getByText('Ковалёв Дмитрий')).toBeTruthy();

    rerender(<NotesSourceWindow conversationId="notes-1" source="notes" onClose={vi.fn()} />);
    expect(mockSources).toHaveBeenLastCalledWith(false);
    rerender(<NotesSourceWindow conversationId="notes-1" source={null} onClose={vi.fn()} />);
    expect(mockSources).toHaveBeenLastCalledWith(false);
  });
});
