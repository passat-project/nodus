// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@nodus/ui/components/tooltip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, ConversationListItem, Paginated } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { api } from '../api-client.js';
import { chatKeys } from './chat-keys.js';
import { ConversationPane } from './conversation-pane.js';
import {
  FeedObserverStub,
  installFeedTestGeometry,
  makeTestConversation,
  makeTestMessage,
} from './conversation-pane.test-geometry.js';
import { resetHeightMemory } from './feed-window-heights.js';
import { useFeedPositionStore } from './feed-position-store.js';
import { useJumpStore } from './jump-store.js';

vi.mock('../api-client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api-client.js')>()),
  api: vi.fn(),
}));

vi.stubGlobal('ResizeObserver', FeedObserverStub);
vi.stubGlobal('IntersectionObserver', FeedObserverStub);

const CONV = '22222222-2222-4222-8222-222222222222';
const ME = 'me-1';
/** 50 серий (> tailRange ≈ 26): w6 гарантированно вне стартового хвоста. */
const TOTAL = 50;

const PAGE: Paginated<ChatMessage> = {
  items: Array.from({ length: TOTAL }, (_, i) => makeTestMessage(CONV, i + 1, 'w')),
  nextCursor: 'cursor-older',
};

const makeConv = (myLastReadSeq: number, unreadCount: number): ConversationListItem =>
  makeTestConversation(CONV, 'Тёплый чат', PAGE.items[TOTAL - 1]!, myLastReadSeq, unreadCount);

beforeEach(() => {
  resetHeightMemory();
  useFeedPositionStore.setState({ byUser: {} });
  useJumpStore.setState({ target: null });
  useAuthStore.setState({
    status: 'authenticated',
    accessToken: 'test',
    user: { id: ME, email: 'me@nodus.by', displayName: 'Я Сам', permissions: [] },
  });
  installFeedTestGeometry();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Потолок на тяжёлый рендер полного `ConversationPane` (50 сообщений) под V8 coverage на 2-vCPU CI. */
const HEAVY_PANE_TIMEOUT_MS = 30_000;

describe('ConversationPane — тёплый stale-кэш и фоновый рефеч (#1868)', () => {
  it(
    'прочитанный чат из тёплого stale-кэша: прокрутка вверх во время isFetching не сбрасывается вниз после ответа рефеча',
    async () => {
      const conv = makeConv(TOTAL, 0);
      let resolveRefetch!: (page: Paginated<ChatMessage>) => void;
      const refetchPromise = new Promise<Paginated<ChatMessage>>((resolve) => {
        resolveRefetch = resolve;
      });
      vi.mocked(api).mockImplementation(async (path: unknown) => {
        const url = String(path);
        if (url.includes('/messages')) return refetchPromise;
        if (url === '/chat/conversations') return { items: [conv], nextCursor: null };
        return { items: [], nextCursor: null };
      });

      const client = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: 0 } },
      });
      client.setQueryData(chatKeys.conversations(), { items: [conv], nextCursor: null });
      client.setQueryData(chatKeys.messages(CONV), PAGE);

      render(
        <QueryClientProvider client={client}>
          <TooltipProvider>
            <ConversationPane conversationId={CONV} conversation={conv} />
          </TooltipProvider>
        </QueryClientProvider>,
      );

      await waitFor(
        () => expect(document.querySelector(`[data-message-id="w${TOTAL}"]`)).not.toBeNull(),
        { timeout: 5000 },
      );
      const vp = document.querySelector('[data-slot="message-scroller-viewport"]') as HTMLElement;
      expect(vp.scrollTop).toBe(vp.scrollHeight - vp.clientHeight);

      // Пользователь прокрутил ленту вверх ДО завершения фонового рефеча.
      act(() => {
        vp.scrollTop = 900;
        vp.dispatchEvent(new Event('scroll'));
      });

      // Фоновый рефеч завершается — позиция читателя обязана сохраниться, без отброса в дно.
      await act(async () => {
        resolveRefetch(PAGE);
        await new Promise((resolve) => setTimeout(resolve, 60));
      });
      expect(vp.scrollTop).toBe(900);
    },
    HEAVY_PANE_TIMEOUT_MS,
  );

  it(
    'тёплый stale-кэш с 45 непрочитанными (w6 вне tailRange): после фонового рефеча встаёт на плашку',
    async () => {
      const conv = makeConv(5, 45);
      vi.mocked(api).mockImplementation(async (path: unknown) => {
        const url = String(path);
        if (url.includes('/messages')) {
          await new Promise((resolve) => setTimeout(resolve, 10));
          return PAGE;
        }
        if (url === '/chat/conversations') return { items: [conv], nextCursor: null };
        return { items: [], nextCursor: null };
      });

      const client = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: 0 } },
      });
      client.setQueryData(chatKeys.conversations(), { items: [conv], nextCursor: null });
      client.setQueryData(chatKeys.messages(CONV), {
        items: PAGE.items.slice(0, 40),
        nextCursor: 'cursor-older',
      });

      render(
        <QueryClientProvider client={client}>
          <TooltipProvider>
            <ConversationPane conversationId={CONV} conversation={conv} />
          </TooltipProvider>
        </QueryClientProvider>,
      );

      await waitFor(
        () => expect(document.querySelector('[data-divider-for="w6"]')).not.toBeNull(),
        {
          timeout: 5000,
        },
      );
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 60));
      });

      const vp = document.querySelector('[data-slot="message-scroller-viewport"]') as HTMLElement;
      expect(document.querySelector('[data-divider-for="w6"]')).not.toBeNull();
      expect(vp.scrollTop).toBeLessThan(vp.scrollHeight - vp.clientHeight - 1500);
    },
    HEAVY_PANE_TIMEOUT_MS,
  );

  it(
    'недостижимое position + приход нового сообщения (unreadCount 0→1): свежий UnreadAnchor не монтируется и не сбрасывает прокрутку',
    async () => {
      const conv0 = makeConv(TOTAL, 0);
      const closedPage: Paginated<ChatMessage> = { items: PAGE.items.slice(5), nextCursor: null };
      useFeedPositionStore.setState({
        byUser: {
          [ME]: {
            [`conversation:${CONV}`]: { messageId: 'gone', seq: 1, offset: 20, at: Date.now() },
          },
        },
      });
      vi.mocked(api).mockImplementation(async (path: unknown) => {
        const url = String(path);
        if (url.includes('/messages')) return closedPage;
        if (url === '/chat/conversations') return { items: [conv0], nextCursor: null };
        return { items: [], nextCursor: null };
      });

      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      client.setQueryData(chatKeys.conversations(), { items: [conv0], nextCursor: null });
      client.setQueryData(chatKeys.messages(CONV), closedPage);

      render(
        <QueryClientProvider client={client}>
          <TooltipProvider>
            <ConversationPane conversationId={CONV} conversation={conv0} />
          </TooltipProvider>
        </QueryClientProvider>,
      );

      await waitFor(
        () => expect(document.querySelector(`[data-message-id="w${TOTAL}"]`)).not.toBeNull(),
        { timeout: 5000 },
      );
      const vp = document.querySelector('[data-slot="message-scroller-viewport"]') as HTMLElement;
      act(() => {
        vp.scrollTop = 900;
        vp.dispatchEvent(new Event('scroll'));
      });

      const conv1 = makeConv(TOTAL, 1);
      await act(async () => {
        client.setQueryData(chatKeys.conversations(), { items: [conv1], nextCursor: null });
        client.setQueryData(chatKeys.messages(CONV), {
          items: [...closedPage.items, makeTestMessage(CONV, TOTAL + 1, 'w')],
          nextCursor: null,
        });
        await new Promise((resolve) => setTimeout(resolve, 60));
      });
      expect(vp.scrollTop).toBe(900);
    },
    HEAVY_PANE_TIMEOUT_MS,
  );
});
