// @vitest-environment jsdom
import { cleanup, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@nodus/ui/components/tooltip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, ConversationListItem, Paginated } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { api } from '../api-client.js';
import { chatKeys } from './chat-keys.js';
import { useFeedPositionStore } from './feed-position-store.js';
import { ThreadFeed } from './thread-feed.js';

vi.mock('../api-client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api-client.js')>()),
  api: vi.fn(),
}));

// jsdom без раскладки: ResizeObserver нужен композеру (авторост поля).
class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
vi.stubGlobal('ResizeObserver', ResizeObserverStub);

/**
 * Хост ленты канала с ОДНОЙ длинной серией (#1134): канал, где пишет один
 * автор, — не один блок на всю историю, а части ограниченной высоты
 * (message-run-parts.ts). Канон серии цел: дата-чип и имя — один раз у
 * начала серии, липкий аватар — у каждой части.
 */

const CONV = '55555555-5555-4555-8555-555555555555';
const ME = 'me-1';
const SCOPE = `feed:${CONV}`;
/** Место у начала серии: пост m1 у верхнего края — смонтированы первые части. */
const PLACE = { messageId: 'm1', seq: 1, offset: 0 };
const TOTAL = 300;

const msg = (seq: number): ChatMessage => ({
  id: `m${seq}`,
  conversationId: CONV,
  seq,
  clientMessageId: `client-m${seq}`,
  author: { id: 'a-1', displayName: 'Анна Смирнова', avatarUrl: null },
  text: `Пост ${seq}`,
  replyToId: null,
  reply: null,
  threadRootId: null,
  threadRepliesCount: 0,
  reactions: [],
  attachments: [],
  editedAt: null,
  deletedAt: null,
  pinned: false,
  forwardedFrom: null,
  readAt: null,
  readBy: [],
  urgent: false,
  mentionedUserIds: [],
  linkPreview: null,
  createdAt: '2026-12-01T09:00:00Z',
});

/** Первые сообщения частей серии из TOTAL=300 постов — литералами (стабильный ключ author:clientMessageId, #1525). */
const HEADS = [
  'a-1:client-m1',
  'a-1:client-m33',
  'a-1:client-m65',
  'a-1:client-m97',
  'a-1:client-m129',
  'a-1:client-m161',
  'a-1:client-m193',
  'a-1:client-m225',
  'a-1:client-m257',
  'a-1:client-m289',
];

const page: Paginated<ChatMessage> = {
  items: Array.from({ length: TOTAL }, (_, i) => msg(i + 1)),
  nextCursor: null,
};

const conversation = {
  id: CONV,
  type: 'channel',
  title: 'Проба канала-монолога',
  avatarUrl: null,
  myRole: 'member',
  permissions: {},
  draft: null,
  visibility: null,
  description: null,
  project: null,
  task: null,
  letter: null,
  membersPreview: [],
  membersCount: 2,
  lastMessage: null,
  lastActivityAt: null,
  unreadCount: 0,
  myLastReadSeq: TOTAL,
  pinned: false,
  muted: false,
  snoozed: false,
} as unknown as ConversationListItem;

const rect = (top: number, height: number): DOMRect =>
  ({ top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top }) as DOMRect;

beforeEach(() => {
  vi.mocked(api).mockReset();
  vi.mocked(api).mockImplementation(async (path: unknown) => {
    const url = String(path);
    if (url.includes('/messages')) return page;
    if (url === '/chat/conversations') return { items: [conversation], nextCursor: null };
    return { items: [], nextCursor: null };
  });
  useAuthStore.setState({
    status: 'authenticated',
    accessToken: 'test',
    user: { id: ME, email: 'me@nodus.by', displayName: 'Я Сам', permissions: [] },
  });
  useFeedPositionStore.setState({
    byUser: { [ME]: { [SCOPE]: { ...PLACE, at: Date.now() } } },
  });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.getAttribute('data-slot') === 'message-scroller-viewport') return rect(100, 600);
    return rect(0, 0);
  });
  // jsdom не держит прокрутку: значение живёт в WeakMap, как у браузера.
  const tops = new WeakMap<Element, number>();
  Object.defineProperty(Element.prototype, 'scrollTop', {
    configurable: true,
    get: function (this: Element) {
      return tops.get(this) ?? 0;
    },
    set: function (this: Element, value: number) {
      tops.set(this, value);
    },
  });
  Object.defineProperty(Element.prototype, 'scrollTo', {
    configurable: true,
    writable: true,
    value: function (this: Element, options: ScrollToOptions) {
      this.scrollTop = options.top ?? this.scrollTop;
    },
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useFeedPositionStore.setState({ byUser: {} });
});

const blocks = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>('[data-feed-block]'),
];
const keyOf = (block: HTMLElement): string => block.getAttribute('data-feed-block') ?? '';
const rowsOf = (block: HTMLElement): string[] =>
  [...block.querySelectorAll('[data-slot="message-scroller-item"][data-message-id]')].map(
    (row) => row.getAttribute('data-message-id') ?? '',
  );
const range = (from: number, to: number): string[] =>
  Array.from({ length: to - from + 1 }, (_, i) => `m${from + i}`);

describe('ThreadFeed — канал-монолог: длинная серия одного автора на частях (#1134)', () => {
  it('серия одного автора — несколько блоков ограниченной высоты, а не один на всю историю', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(chatKeys.messages(CONV), page);
    render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <ThreadFeed
            conversationId={CONV}
            onOpenThread={() => undefined}
            onCloseThread={() => undefined}
            openThreadId={null}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(document.querySelector('[data-message-id="m1"]')).not.toBeNull();
    });

    const mounted = blocks();
    const heads = HEADS;
    // Первый блок — дата-чип дня, далее части серии по порядку.
    expect(keyOf(mounted[0]!)).toBe('day:a-1:client-m1');
    const parts = mounted.slice(1);
    expect(parts.map(keyOf)).toEqual(heads.slice(0, parts.length));
    expect(parts.length).toBeGreaterThan(1);

    // Каждый блок-часть: сообщения подряд, от своего ключа до следующей части.
    const seqFromKey = (key: string): number => Number(key.replace(/^a-1:client-m/, ''));
    parts.forEach((block, index) => {
      const from = seqFromKey(keyOf(block));
      const to = index + 1 < heads.length ? seqFromKey(heads[index + 1]!) - 1 : TOTAL;
      expect(rowsOf(block)).toEqual(range(from, to));
      // 39 = полная часть 32 + минимальный остаток 8 − 1: блок окна ограничен.
      expect(to - from + 1).toBeLessThanOrEqual(39);
    });
  });

  it('канон серии цел: имя и дата-чип — один раз у начала, липкий аватар — ОДИН на всю группу частей', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(chatKeys.messages(CONV), page);
    render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <ThreadFeed
            conversationId={CONV}
            onOpenThread={() => undefined}
            onCloseThread={() => undefined}
            openThreadId={null}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(blocks().length).toBeGreaterThan(2);
    });

    // Имя автора — только у первого поста серии, не у первой строки каждой части.
    const names = [...document.querySelectorAll('[data-feed-block] *')].filter(
      (el) => el.children.length === 0 && el.textContent === 'Анна Смирнова',
    );
    expect(names).toHaveLength(1);
    const nameRow = names[0]!.closest('[data-message-id]');
    expect(nameRow?.getAttribute('data-message-id')).toBe('m1');
    // Дата-чип — один, отдельным блоком над серией.
    expect(document.querySelectorAll('[data-feed-block] [data-day-chip]')).toHaveLength(1);
    expect(
      document
        .querySelector('[data-feed-block] [data-day-chip]')
        ?.closest('[data-feed-block]')
        ?.getAttribute('data-feed-block'),
    ).toBe('day:a-1:client-m1');
    // Все видимые части серии объединены в единый subgrid-контейнер с ОДНИМ
    // нативным sticky-аватаром (без швов, дублей и JS-дирижёра).
    const group = document.querySelector('[data-feed-series="a-1:client-m1"]');
    expect(group).not.toBeNull();
    expect(group?.querySelectorAll('[data-slot="message-run-avatar"]')).toHaveLength(1);
  });
});
