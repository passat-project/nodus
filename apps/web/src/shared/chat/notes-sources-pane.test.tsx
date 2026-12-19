// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConversationListItem, FavoriteSources } from '@nodus/contracts';

import { NotesSourcesPane } from './notes-sources-pane.js';

const mockSources = vi.fn<() => { data?: FavoriteSources; isLoading: boolean }>();
const mockConversations = vi.fn<() => { data?: { items: ConversationListItem[] } }>();

vi.mock('../auth-store.js', () => ({
  useAuthStore: (selector: (s: { user: { id: string } | null }) => unknown) =>
    selector({ user: { id: 'me-1' } }),
}));

vi.mock('./vault-api.js', () => ({
  useFavoriteSources: () => mockSources(),
}));

vi.mock('./chat-queries.js', () => ({
  useConversations: () => mockConversations(),
}));

/**
 * Правая панель «Избранное по чатам» (#1678): личные беседы (`direct`) обязаны
 * отображать имя собеседника, а не сырой `conversationId`, даже когда
 * `conversation.title === null` или беседа не попала на первую страницу списка.
 */
describe('NotesSourcesPane (#1678)', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('показывает имя собеседника из membersPreview для direct-чата с title = null', () => {
    mockSources.mockReturnValue({
      isLoading: false,
      data: {
        notes: { count: 0, lastAt: null },
        counts: { image: 0, video: 0, audio: 0, document: 0, link: 0 },
        sources: [
          {
            conversationId: '01950000-0000-7000-8000-000000000001',
            title: null,
            conversationType: 'direct',
            lastFavoritedAt: '2026-12-19T10:00:00.000Z',
            count: 2,
          },
        ],
      },
    });
    mockConversations.mockReturnValue({
      data: {
        items: [
          {
            id: '01950000-0000-7000-8000-000000000001',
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

    render(<NotesSourcesPane onOpenSource={vi.fn()} onOpenVaultType={vi.fn()} />);

    expect(screen.getByText('Смирнова Анна')).toBeTruthy();
    expect(screen.queryByText('01950000-0000-7000-8000-000000000001')).toBeNull();
  });

  it('использует серверный source.title, если direct-чата нет на первой странице useConversations', () => {
    mockSources.mockReturnValue({
      isLoading: false,
      data: {
        notes: { count: 0, lastAt: null },
        counts: { image: 0, video: 0, audio: 0, document: 0, link: 0 },
        sources: [
          {
            conversationId: '01950000-0000-7000-8000-000000000002',
            title: 'Ковалёв Дмитрий Сергеевич',
            conversationType: 'direct',
            lastFavoritedAt: '2026-12-19T10:00:00.000Z',
            count: 1,
          },
        ],
      },
    });
    mockConversations.mockReturnValue({ data: { items: [] } });

    render(<NotesSourcesPane onOpenSource={vi.fn()} onOpenVaultType={vi.fn()} />);

    expect(screen.getByText('Ковалёв Дмитрий')).toBeTruthy();
    expect(screen.queryByText('01950000-0000-7000-8000-000000000002')).toBeNull();
  });
});
