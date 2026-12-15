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
import { ConversationPane } from './conversation-pane.js';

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
 * Хост ленты беседы с ОДНОЙ длинной серией (#1134): монолог одного автора —
 * не один блок на всю серию, а части ограниченной высоты
 * (message-run-parts.ts). Канон серии цел: имя и дата-чип — один раз у
 * начала серии, липкий аватар — у каждой части.
 */

const CONV = '66666666-6666-4666-8666-666666666666';
const ME = 'me-1';
const SCOPE = `conversation:${CONV}`;
/** Место у начала серии: строка m1 у верхнего края — смонтированы обе части. */
const PLACE = { messageId: 'm1', seq: 1, offset: 0 };
/** 60 строк одного автора: части 32 + 28 (message-run-parts.ts), стабильный ключ author:clientMessageId (#1525). */
const PART_HEADS = ['a-1:client-m1', 'a-1:client-m33'];

const msg = (seq: number): ChatMessage => ({
  id: `m${seq}`,
  conversationId: CONV,
  seq,
  clientMessageId: `client-m${seq}`,
  author: { id: 'a-1', displayName: 'Анна Смирнова', avatarUrl: null },
  text: `текст ${seq}`,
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

const page: Paginated<ChatMessage> = {
  items: Array.from({ length: 60 }, (_, i) => msg(i + 1)),
  nextCursor: null,
};

const conversation = {
  id: CONV,
  type: 'group',
  title: 'Проба монолога',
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
  myLastReadSeq: 60,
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

describe('ConversationPane — монолог одного автора на частях (#1134)', () => {
  it('длинная серия — части ограниченной высоты (32 + 28), а не один блок; имя и дата-чип — у начала серии', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(chatKeys.messages(CONV), page);
    render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <ConversationPane conversationId={CONV} conversation={conversation} />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(blocks().map(keyOf)).toEqual(['day:a-1:client-m1', ...PART_HEADS]);
    });

    const [, head, tail] = blocks();
    expect(rowsOf(head!)).toEqual(range(1, 32));
    expect(rowsOf(tail!)).toEqual(range(33, 60));

    // Имя автора — в первом пузыре СЕРИИ, не каждой части.
    const names = [...document.querySelectorAll('[data-feed-block] *')].filter(
      (el) => el.children.length === 0 && el.textContent === 'Анна Смирнова',
    );
    expect(names).toHaveLength(1);
    expect(names[0]!.closest('[data-message-id]')?.getAttribute('data-message-id')).toBe('m1');
    // Дата-чип — один, отдельным блоком над серией.
    const chips = document.querySelectorAll('[data-feed-block] [data-day-chip]');
    expect(chips).toHaveLength(1);
    expect(chips[0]!.closest('[data-feed-block]')?.getAttribute('data-feed-block')).toBe(
      'day:a-1:client-m1',
    );
    // Липкий аватар — ОДИН на всю объединённую группу частей серии.
    const group = document.querySelector('[data-feed-series="a-1:client-m1"]');
    expect(group).not.toBeNull();
    expect(group?.querySelectorAll('[data-slot="message-run-avatar"]')).toHaveLength(1);
  });
});
