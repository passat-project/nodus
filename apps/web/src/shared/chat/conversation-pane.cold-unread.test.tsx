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
import { resetHeightMemory } from './feed-window-heights.js';
import { useFeedPositionStore } from './feed-position-store.js';
import { useJumpStore } from './jump-store.js';
import { unreadDividerContextMargin } from './unread-scroll-margin.js';

vi.mock('../api-client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api-client.js')>()),
  api: vi.fn(),
}));

class ObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
vi.stubGlobal('ResizeObserver', ObserverStub);
vi.stubGlobal('IntersectionObserver', ObserverStub);

const CONV = '11111111-1111-4111-8111-111111111111';
const ME = 'me-1';
const BLOCK_H = 60;
const DIVIDER_H = 34;
const VIEWPORT_H = 600;
const VIEWPORT_TOP = 100;
/** 50 отдельных серий (> tailRange ≈ 26): m6 гарантированно вне стартового хвоста. */
const TOTAL = 50;

/** Сообщение беседы от разных авторов, чтобы каждый блок был отдельной серией. */
const msg = (seq: number, authorId = `a-${seq % 5}`): ChatMessage => ({
  id: `m${seq}`,
  conversationId: CONV,
  seq,
  clientMessageId: `client-m${seq}`,
  author: { id: authorId, displayName: `Автор ${authorId}`, avatarUrl: null },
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
  createdAt: '2026-12-25T09:00:00Z',
});

const PAGE: Paginated<ChatMessage> = {
  items: Array.from({ length: TOTAL }, (_, i) => msg(i + 1)),
  nextCursor: 'cursor-older',
};

/** Строка беседы для холодного входа с заданным порогом прочтения. */
const makeConv = (myLastReadSeq: number, unreadCount: number): ConversationListItem =>
  ({
    id: CONV,
    type: 'group',
    title: 'Групповой чат',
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
    membersCount: 10,
    lastMessage: PAGE.items[TOTAL - 1]!,
    lastActivityAt: '2026-12-25T09:00:00Z',
    unreadCount,
    unread: { urgent: 0, important: 0, normal: unreadCount, quiet: 0 },
    myLastReadSeq,
    pinned: true,
    muted: false,
    snoozed: false,
  }) as unknown as ConversationListItem;

/**
 * Быстрая геометрия вьюпорта `MessageScroller` в jsdom: за один проход считает
 * `total` и позиции блоков/плашек без двойного `scrollHeight`, чтобы ловить
 * гонку `MutationObserver` примитива с `UnreadAnchor` без O(N²) под coverage.
 */
function installFeedGeometry(): void {
  const scrollTops = new WeakMap<Element, number>();
  const measureContent = (vp: Element) => {
    const group = vp.querySelector('[data-slot="message-group"]');
    const boxes = new Map<Element, { top: number; height: number }>();
    if (!group) return { total: 0, boxes };
    let y = 8;
    for (const child of Array.from(group.children) as HTMLElement[]) {
      if (child.hasAttribute('data-feed-spacer')) {
        const h = Number.parseFloat(child.style.height) || 0;
        boxes.set(child, { top: y, height: h });
        y += h;
      } else if (child.hasAttribute('data-feed-sentinel')) {
        boxes.set(child, { top: y, height: 1 });
        y += 1;
      } else if (child.hasAttribute('data-feed-block')) {
        boxes.set(child, { top: y, height: BLOCK_H });
        y += BLOCK_H;
      } else if (child.getAttribute('data-slot') === 'message-run-group') {
        const groupStart = y;
        for (const part of Array.from(child.children) as HTMLElement[]) {
          if (!part.hasAttribute('data-feed-block')) continue;
          const divider = part.querySelector('[data-divider-for]');
          const h = BLOCK_H + (divider ? DIVIDER_H : 0);
          boxes.set(part, { top: y, height: h });
          if (divider) boxes.set(divider, { top: y, height: DIVIDER_H });
          const row = part.querySelector('[data-message-id]');
          if (row) boxes.set(row, { top: y + (divider ? DIVIDER_H : 0), height: BLOCK_H });
          y += h;
        }
        boxes.set(child, { top: groupStart, height: y - groupStart });
      } else {
        boxes.set(child, { top: y, height: 24 });
        y += 24;
      }
    }
    return { total: y, boxes };
  };

  Object.defineProperty(Element.prototype, 'clientHeight', {
    configurable: true,
    get(this: Element) {
      return this.getAttribute('data-slot') === 'message-scroller-viewport' ? VIEWPORT_H : 0;
    },
  });
  Object.defineProperty(Element.prototype, 'scrollHeight', {
    configurable: true,
    get(this: Element) {
      return this.getAttribute('data-slot') === 'message-scroller-viewport'
        ? Math.max(VIEWPORT_H, measureContent(this).total)
        : 0;
    },
  });
  Object.defineProperty(Element.prototype, 'scrollTop', {
    configurable: true,
    get(this: Element) {
      if (this.getAttribute('data-slot') !== 'message-scroller-viewport') return 0;
      const max = Math.max(0, measureContent(this).total - VIEWPORT_H);
      return Math.min(scrollTops.get(this) ?? 0, max);
    },
    set(this: Element, value: number) {
      if (this.getAttribute('data-slot') !== 'message-scroller-viewport') return;
      const max = Math.max(0, measureContent(this).total - VIEWPORT_H);
      scrollTops.set(this, Math.min(Math.max(0, value), max));
    },
  });
  Object.defineProperty(Element.prototype, 'scrollTo', {
    configurable: true,
    writable: true,
    value(this: Element, arg: ScrollToOptions | number) {
      this.scrollTop = typeof arg === 'number' ? arg : (arg.top ?? this.scrollTop);
    },
  });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.getAttribute('data-slot') === 'message-scroller-viewport') {
      return {
        top: VIEWPORT_TOP,
        bottom: VIEWPORT_TOP + VIEWPORT_H,
        height: VIEWPORT_H,
        left: 0,
        right: 400,
        width: 400,
      } as DOMRect;
    }
    if (
      !this.hasAttribute('data-feed-block') &&
      !this.hasAttribute('data-divider-for') &&
      !this.hasAttribute('data-message-id') &&
      !this.hasAttribute('data-feed-spacer') &&
      this.getAttribute('data-slot') !== 'message-run-group'
    ) {
      return { top: 0, bottom: 0, height: 0, left: 0, right: 0, width: 0 } as DOMRect;
    }
    const vp = this.closest('[data-slot="message-scroller-viewport"]');
    if (!vp) return { top: 0, bottom: 0, height: 0, left: 0, right: 0, width: 0 } as DOMRect;
    const measured = measureContent(vp);
    const box = measured.boxes.get(this);
    if (!box) return { top: 0, bottom: 0, height: 0, left: 0, right: 0, width: 0 } as DOMRect;
    const st = Math.min(scrollTops.get(vp) ?? 0, Math.max(0, measured.total - VIEWPORT_H));
    const top = VIEWPORT_TOP + box.top - st;
    return {
      top,
      bottom: top + box.height,
      height: box.height,
      left: 0,
      right: 400,
      width: 400,
    } as DOMRect;
  });
}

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
  installFeedGeometry();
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
    expect(dividerOffset).toBeCloseTo(unreadDividerContextMargin(VIEWPORT_H), 0);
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
      items: Array.from({ length: TOTAL }, (_, i) => msg(i + 1, i + 1 > 45 ? ME : `a-${i % 5}`)),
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
