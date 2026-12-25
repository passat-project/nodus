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
  TEST_VIEWPORT_H,
} from './conversation-pane.test-geometry.js';
import { resetHeightMemory } from './feed-window-heights.js';
import { useFeedPositionStore } from './feed-position-store.js';
import { useJumpStore } from './jump-store.js';
import { unreadDividerContextMargin } from './unread-scroll-margin.js';

vi.mock('../api-client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api-client.js')>()),
  api: vi.fn(),
}));

vi.stubGlobal('ResizeObserver', FeedObserverStub);
vi.stubGlobal('IntersectionObserver', FeedObserverStub);

const CONV = '11111111-1111-4111-8111-111111111111';
const ME = 'me-1';
/** 50 отдельных серий (> tailRange ≈ 26): m6 гарантированно вне стартового хвоста. */
const TOTAL = 50;

const PAGE: Paginated<ChatMessage> = {
  items: Array.from({ length: TOTAL }, (_, i) => makeTestMessage(CONV, i + 1, 'm')),
  nextCursor: 'cursor-older',
};

const makeConv = (myLastReadSeq: number, unreadCount: number): ConversationListItem =>
  makeTestConversation(
    CONV,
    'Групповой чат',
    PAGE.items[TOTAL - 1]!,
    myLastReadSeq,
    unreadCount,
    true,
  );

/** Монтирует `ConversationPane` с пустым кэшем сообщений и дожидается оседания microtask/rAF. */
async function mountCold(
  conv: ConversationListItem,
  page: Paginated<ChatMessage>,
  waitSelector: string,
): Promise<HTMLElement> {
  vi.mocked(api).mockImplementation(async (path: unknown) => {
    const url = String(path);
    if (url.includes('/messages')) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return page;
    }
    if (url === '/chat/conversations') return { items: [conv], nextCursor: null };
    return { items: [], nextCursor: null };
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(chatKeys.conversations(), { items: [conv], nextCursor: null });
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ConversationPane conversationId={CONV} conversation={conv} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(document.querySelector(waitSelector)).not.toBeNull(), {
    timeout: 5000,
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 60));
  });
  return document.querySelector('[data-slot="message-scroller-viewport"]') as HTMLElement;
}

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

describe('ConversationPane — холодный вход и гонка MutationObserver (#1868)', () => {
  it('холодный вход с 45 непрочитанными (m6 вне tailRange): встаёт на плашку, не сбрасывается вниз', async () => {
    const vp = await mountCold(makeConv(5, 45), PAGE, '[data-divider-for="m6"]');
    const divider = document.querySelector('[data-divider-for="m6"]') as HTMLElement | null;
    expect(divider).not.toBeNull();
    expect(vp.scrollTop).toBeLessThan(vp.scrollHeight - vp.clientHeight - 1500);
    const dividerOffset = divider!.getBoundingClientRect().top - vp.getBoundingClientRect().top;
    expect(dividerOffset).toBeCloseTo(unreadDividerContextMargin(TEST_VIEWPORT_H), 0);
  });

  it('холодный вход с 3 непрочитанными (хвост помещается на экран, #1611): дожимает до точного дна', async () => {
    const vp = await mountCold(makeConv(47, 3), PAGE, '[data-divider-for="m48"]');
    expect(vp.scrollTop).toBe(vp.scrollHeight - vp.clientHeight);
    expect(document.querySelector('[data-divider-for="m48"]')).not.toBeNull();
  });

  it('холодный вход без непрочитанных при скрытой вкладке: useFeedWindow садит ленту на точное дно', async () => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    try {
      const vp = await mountCold(makeConv(TOTAL, 0), PAGE, `[data-message-id="m${TOTAL}"]`);
      expect(vp.scrollTop).toBe(vp.scrollHeight - vp.clientHeight);
    } finally {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    }
  });

  it('холодный вход с unreadCount > 0, но все новые сообщения свои (firstUnreadId === null): садит на дно', async () => {
    const mineTail: Paginated<ChatMessage> = {
      items: Array.from({ length: TOTAL }, (_, i) =>
        makeTestMessage(CONV, i + 1, 'm', i + 1 > 45 ? ME : `a-${i % 5}`),
      ),
      nextCursor: 'cursor-older',
    };
    const vp = await mountCold(makeConv(45, 5), mineTail, `[data-message-id="m${TOTAL}"]`);
    expect(vp.scrollTop).toBe(vp.scrollHeight - vp.clientHeight);
  });

  it('холодный вход по jump к старому сообщению m6 (вне tailRange): открывается на m6, не сбрасывается вниз', async () => {
    useJumpStore.getState().request(CONV, 'm6');
    const vp = await mountCold(makeConv(TOTAL, 0), PAGE, '[data-message-id="m6"]');
    expect(document.querySelector('[data-message-id="m6"]')).not.toBeNull();
    expect(vp.scrollTop).toBeLessThan(vp.scrollHeight - vp.clientHeight - 1500);
  });
});
