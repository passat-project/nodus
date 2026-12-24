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
import { resetHeightMemory } from './feed-window-heights.js';
import { useJumpStore } from './jump-store.js';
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
 * Хост ленты канала целиком (#1134, #1135): гейт места → тело ленты. Данные
 * уже в кэше — возврат переключением в списке. Здесь настоящий порядок
 * монтирования хоста (ссылка на вьюпорт, прыжок примитива, якорь места,
 * окно серии постов) — стенд окна его не видит.
 */

const CONV = '22222222-2222-4222-8222-222222222222';
const ME = 'me-1';
const SCOPE = `feed:${CONV}`;
/** Место: пост m5 на 48 px ниже верхнего края экрана. */
const PLACE = { messageId: 'm5', seq: 5, offset: 48 };
/** Второй канал — для смены беседы без ремаунта; его место — пост b-120. */
const CONV_B = '33333333-3333-4333-8333-333333333333';
const PLACE_B = { messageId: 'b-120', seq: 120, offset: 48 };

/** Посты чередующихся авторов — каждый пост своя серия, то есть свой блок окна. */
const msg = (seq: number, conversationId = CONV, id = `m${seq}`): ChatMessage => ({
  id,
  conversationId,
  seq,
  clientMessageId: `client-${id}`,
  author: { id: seq % 2 === 0 ? 'a-2' : 'a-1', displayName: 'Анна Смирнова', avatarUrl: null },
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

const page: Paginated<ChatMessage> = {
  items: Array.from({ length: 200 }, (_, i) => msg(i + 1)),
  nextCursor: null,
};
const pageB: Paginated<ChatMessage> = {
  items: Array.from({ length: 200 }, (_, i) => msg(i + 1, CONV_B, `b-${i + 1}`)),
  nextCursor: null,
};

const conversation = {
  id: CONV,
  type: 'channel',
  title: 'Проба канала',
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
const conversationB = { ...conversation, id: CONV_B, title: 'Проба канала Б' };

const rect = (top: number, height: number): DOMRect =>
  ({ top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top }) as DOMRect;

beforeEach(() => {
  vi.mocked(api).mockReset();
  vi.mocked(api).mockImplementation(async (path: unknown) => {
    const url = String(path);
    if (url.includes('/messages')) return page;
    if (url === '/chat/conversations')
      return { items: [conversation, conversationB], nextCursor: null };
    return { items: [], nextCursor: null };
  });
  useAuthStore.setState({
    status: 'authenticated',
    accessToken: 'test',
    user: { id: ME, email: 'me@nodus.by', displayName: 'Я Сам', permissions: [] },
  });
  // Раскладка руками: пост места на 240, вьюпорт (край экрана) на 100.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.getAttribute('data-message-id') === PLACE.messageId) return rect(240, 40);
    if (this.getAttribute('data-message-id') === PLACE_B.messageId) return rect(240, 40);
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
  useJumpStore.setState({ target: null });
});

const feed = (): HTMLElement =>
  document.querySelector('[data-slot="message-scroller-viewport"]') as HTMLElement;
const blockKeys = (): string[] =>
  [...document.querySelectorAll('[data-feed-block]')].map(
    (el) => el.getAttribute('data-feed-block') ?? '',
  );

describe('ThreadFeed — лента канала на окне, открытие на запомненном месте', () => {
  it('данные в кэше: канал открывается на месте чтения, а не вниз', async () => {
    useFeedPositionStore.setState({ byUser: { [ME]: { [SCOPE]: { ...PLACE, at: Date.now() } } } });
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
      expect(document.querySelector('[data-message-id="m5"]')).not.toBeNull();
    });
    // Пост места — на 48 px ниже края: 240 − 100 − 48.
    expect(feed().scrollTop).toBe(92);
  });

  it('в DOM окно серии постов у места, а не вся лента', async () => {
    useFeedPositionStore.setState({ byUser: { [ME]: { [SCOPE]: { ...PLACE, at: Date.now() } } } });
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
      expect(blockKeys()).toContain('a-1:client-m5');
    });
    const keys = blockKeys();
    expect(keys.length).toBeGreaterThan(1);
    expect(keys.length).toBeLessThan(page.items.length);
    // Место — у начала списка: первым стоит блок дата-чипа, далее посты.
    expect(keys[0]).toBe('day:a-1:client-m1');
    expect(keys[1]).toBe('a-1:client-m1');
    expect(keys.indexOf('a-1:client-m5')).toBe(5);
  });

  it('места нет: лента канала рендерит хвост, а не начало', async () => {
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
      expect(blockKeys().at(-1)).toBe('a-2:client-m200');
    });
    const keys = blockKeys();
    expect(keys.length).toBeGreaterThan(1);
    expect(keys.length).toBeLessThan(page.items.length);
    expect(keys).not.toContain('a-1:client-m1');
  });

  it('смена канала без ремаунта: новый канал открывается на своём месте, а не на месте прежнего', async () => {
    const at = Date.now();
    useFeedPositionStore.setState({
      byUser: { [ME]: { [SCOPE]: { ...PLACE, at }, [`feed:${CONV_B}`]: { ...PLACE_B, at } } },
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(chatKeys.messages(CONV), page);
    client.setQueryData(chatKeys.messages(CONV_B), pageB);
    const tree = (conversationId: string) => (
      <QueryClientProvider client={client}>
        <TooltipProvider>
          {/* Хост НЕ ключит по беседе — как ChatWorkspace («карточка мессенджера
              подменяет верхнюю»): ключ обязан стоять внутри ThreadFeed. */}
          <ThreadFeed
            conversationId={conversationId}
            onOpenThread={() => undefined}
            onCloseThread={() => undefined}
            openThreadId={null}
          />
        </TooltipProvider>
      </QueryClientProvider>
    );
    const { rerender } = render(tree(CONV));
    await waitFor(() => {
      expect(document.querySelector('[data-message-id="m5"]')).not.toBeNull();
    });
    expect(feed().scrollTop).toBe(92);

    rerender(tree(CONV_B));
    await waitFor(() => {
      expect(document.querySelector('[data-message-id^="b-"]')).not.toBeNull();
    });
    // Место канала Б — b-120 (на 48 px ниже края), а не «m5 → b-5» — след места канала А.
    expect(document.querySelector('[data-message-id="b-120"]')).not.toBeNull();
    expect(document.querySelector('[data-message-id="b-5"]')).toBeNull();
    expect(feed().scrollTop).toBe(92);
  });

  it('активный jumpTarget канала побеждает запомненное место чтения', async () => {
    resetHeightMemory();
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      if (this.getAttribute('data-message-id') === PLACE.messageId) return rect(240, 40);
      if (this.getAttribute('data-slot') === 'message-scroller-viewport') return rect(100, 600);
      if (this.hasAttribute('data-feed-block')) return rect(0, 40);
      return rect(0, 0);
    });
    useFeedPositionStore.setState({ byUser: { [ME]: { [SCOPE]: { ...PLACE, at: Date.now() } } } });
    useJumpStore.getState().request(CONV, 'm180', null);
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
      expect(document.querySelector('[data-message-id="m180"]')).not.toBeNull();
      // Сохранённое место `m5` подавлено — ждём в том же waitFor на случай отложенного rAF под нагрузкой.
      expect(document.querySelector('[data-message-id="m5"]')).toBeNull();
    });
    expect(feed().scrollTop).not.toBe(92);
  });
});
