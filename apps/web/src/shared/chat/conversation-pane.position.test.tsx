// @vitest-environment jsdom
import { cleanup, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@nodus/ui/components/tooltip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, ConversationListItem, Paginated } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { api } from '../api-client.js';
import { chatKeys } from './chat-keys.js';
import { ConversationPane } from './conversation-pane.js';
import { useFeedPositionStore } from './feed-position-store.js';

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
 * Хост ленты беседы целиком (#1135): открытие на запомненном месте чтения.
 * Данные беседы уже в кэше — так бывает при возврате переключением в списке.
 * Здесь настоящий порядок монтирования хоста (ссылка на вьюпорт, прыжок
 * примитива, якорь места) — стенд окна его не видит.
 */

const CONV = '11111111-1111-4111-8111-111111111111';
const ME = 'me-1';
const SCOPE = `conversation:${CONV}`;
/** Место: строка m5 на 48 px ниже верхнего края экрана. */
const PLACE = { messageId: 'm5', seq: 5, offset: 48 };
/** Вторая беседа — для смены без ремаунта; её место — строка b-20. */
const CONV_B = '44444444-4444-4444-8444-444444444444';
const SCOPE_B = `conversation:${CONV_B}`;
const PLACE_B = { messageId: 'b-20', seq: 20, offset: 48 };

const msg = (seq: number, conversationId = CONV, id = `m${seq}`): ChatMessage => ({
  id,
  conversationId,
  seq,
  clientMessageId: `client-${id}`,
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
const pageB: Paginated<ChatMessage> = {
  items: Array.from({ length: 60 }, (_, i) => msg(i + 1, CONV_B, `b-${i + 1}`)),
  nextCursor: null,
};

const conversation = {
  id: CONV,
  type: 'group',
  title: 'Проба места',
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
const conversationB = { ...conversation, id: CONV_B, title: 'Проба места Б' };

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
    user: {
      id: ME,
      email: 'me@nodus.by',
      displayName: 'Я Сам',
      permissions: [],
    },
  });
  useFeedPositionStore.setState({ byUser: { [ME]: { [SCOPE]: { ...PLACE, at: Date.now() } } } });
  // Раскладка руками: строка места на 240, вьюпорт (край экрана) на 100.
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
});

const scrollTopOf = (): number =>
  (document.querySelector('[data-slot="message-scroller-viewport"]') as HTMLElement).scrollTop;

describe('ConversationPane — открытие на запомненном месте (#1135)', () => {
  it('данные беседы в кэше: лента открывается на месте, а не вниз', async () => {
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
      expect(document.querySelector('[data-message-id="m5"]')).not.toBeNull();
    });
    // Строка места — на 48 px ниже края: 240 − 100 − 48.
    expect(scrollTopOf()).toBe(92);
  });

  it('смена беседы без ремаунта: новая беседа открывается на своём месте, а не на месте прежней', async () => {
    const at = Date.now();
    useFeedPositionStore.setState({
      byUser: { [ME]: { [SCOPE]: { ...PLACE, at }, [SCOPE_B]: { ...PLACE_B, at } } },
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(chatKeys.messages(CONV), page);
    client.setQueryData(chatKeys.messages(CONV_B), pageB);
    const tree = (conversationId: string, item: ConversationListItem) => (
      <QueryClientProvider client={client}>
        <TooltipProvider>
          {/* Хост НЕ ключит по беседе — смена беседы в мессенджере идёт без
              ремаунта; ключ обязан стоять внутри панели. */}
          <ConversationPane conversationId={conversationId} conversation={item} />
        </TooltipProvider>
      </QueryClientProvider>
    );
    const { rerender } = render(tree(CONV, conversation));
    await waitFor(() => {
      expect(document.querySelector('[data-message-id="m5"]')).not.toBeNull();
    });
    expect(scrollTopOf()).toBe(92);

    rerender(tree(CONV_B, conversationB as unknown as ConversationListItem));
    await waitFor(() => {
      expect(document.querySelector('[data-message-id^="b-"]')).not.toBeNull();
    });
    // Место беседы Б — b-20 на 48 px ниже края (240 − 100 − 48): след места
    // беседы А («m5 → b5») сел бы на другой строке.
    expect(document.querySelector('[data-message-id="b-20"]')).not.toBeNull();
    expect(scrollTopOf()).toBe(92);
  });
});
