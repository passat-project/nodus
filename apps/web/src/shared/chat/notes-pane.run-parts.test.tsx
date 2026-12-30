// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useAuthStore } from '../auth-store.js';
import { NotesPane } from './notes-pane.js';

/**
 * Витрина «Избранного» с длинной серией (#1134): свои записи одного дня —
 * одна серия, и без разреза она была ОДНИМ блоком окна на все записи
 * (message-run-parts.ts). Здесь 100 своих записей: части 32 + 32 + 36.
 */

const ME = 'me-1';
const TOTAL = 100;
const note = (seq: number) => ({
  id: `m${seq}`,
  conversationId: 'notes-1',
  seq,
  clientMessageId: `client-${seq}`,
  author: { id: ME, displayName: 'Я Сам', avatarUrl: null },
  text: `запись ${seq}`,
  replyToId: null,
  reply: null,
  deletedAt: null,
  pinned: false,
  forwardedFrom: null,
  threadRootId: null,
  threadRepliesCount: 0,
  reactions: [],
  attachments: [],
  editedAt: null,
  readAt: null,
  readBy: [],
  urgent: false,
  mentionedUserIds: [],
  linkPreview: null,
  createdAt: '2026-11-12T09:00:00Z',
});

vi.mock('./chat-queries.js', () => ({
  useConversations: () => ({ data: { items: [{ id: 'notes-1' }] } }),
  useConversationMessages: () => ({
    data: {
      items: Array.from({ length: TOTAL }, (_, i) => note(i + 1)),
      nextCursor: null,
    },
    isLoading: false,
  }),
}));

vi.mock('./favorites-api.js', async () => {
  const actual = await vi.importActual<typeof import('./favorites-api.js')>('./favorites-api.js');
  return {
    ...actual,
    useFavorites: () => ({
      data: { pages: [{ items: [] }] },
      isLoading: false,
      hasNextPage: false,
      fetchNextPage: () => Promise.resolve({}),
    }),
  };
});

vi.mock('./message-menu.js', () => ({
  MessageMenu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

vi.mock('./chat-composer.js', () => ({
  ChatComposer: () => <div data-testid="composer" />,
}));

vi.mock('./use-conversation-host.js', () => ({ useConversationHost: () => {} }));

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({
    status: 'authenticated',
    accessToken: 'test',
    user: { id: ME, email: 'me@nodus.by', displayName: 'Я Сам', permissions: [] },
  });
});

const blocks = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>('[data-feed-block]'),
];
const keyOf = (block: HTMLElement): string => block.getAttribute('data-feed-block') ?? '';

describe('NotesPane — свои записи одной серией на частях окна (#1134)', () => {
  it('100 своих записей — блоки 32 + 32 + 36 с одним общим аватаром на серию', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={client}>
        <NotesPane conversationId="notes-1" />
      </QueryClientProvider>,
    );
    await waitFor(
      () => {
        expect(blocks().length).toBeGreaterThan(2);
      },
      { timeout: 10_000 },
    );

    const mounted = blocks();
    expect(mounted.map(keyOf)).toEqual([
      'day:me-1:client-1',
      'me-1:client-1',
      'me-1:client-33',
      'me-1:client-65',
    ]);
    const parts = mounted.slice(1);
    parts.forEach((block, index) => {
      const from = [1, 33, 65][index]!;
      const to = [32, 64, 100][index]!;
      const rows = [
        ...block.querySelectorAll('[data-slot="message-scroller-item"][data-message-id]'),
      ].map((row) => Number(row.getAttribute('data-message-id')!.slice(1)));
      expect(rows).toEqual(Array.from({ length: to - from + 1 }, (_, i) => from + i));
    });
    const group = container.querySelector('[data-feed-series="me-1:client-1"]');
    expect(group).not.toBeNull();
    expect(group?.querySelectorAll('[data-slot="message-run-avatar"]')).toHaveLength(1);
    expect(container.querySelector('[data-slot="message-scroller"]')).not.toBeNull();
  }, 30_000);
});
