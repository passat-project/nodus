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

const CONV = '22222222-2222-4222-8222-222222222222';
const ME = 'me-1';
const BLOCK_H = 60;
const DIVIDER_H = 34;
const VIEWPORT_H = 600;
const VIEWPORT_TOP = 100;

/** Сообщение беседы от разных авторов для тестов тёплого stale-кэша (#1868). */
const msg = (seq: number): ChatMessage => ({
  id: `w${seq}`,
  conversationId: CONV,
  seq,
  clientMessageId: `client-w${seq}`,
  author: { id: `a-${seq % 5}`, displayName: `Автор ${seq % 5}`, avatarUrl: null },
  text: `сообщение ${seq}`,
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

const PAGE_100: Paginated<ChatMessage> = {
  items: Array.from({ length: 100 }, (_, i) => msg(i + 1)),
  nextCursor: 'cursor-older',
};

const makeConv = (myLastReadSeq: number, unreadCount: number): ConversationListItem =>
  ({
    id: CONV,
    type: 'group',
    title: 'Тёплый чат',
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
    lastMessage: PAGE_100.items[99]!,
    lastActivityAt: '2026-12-25T09:00:00Z',
    unreadCount,
    unread: { urgent: 0, important: 0, normal: unreadCount, quiet: 0 },
    myLastReadSeq,
    pinned: false,
    muted: false,
    snoozed: false,
  }) as unknown as ConversationListItem;

/** Геометрия вьюпорта `MessageScroller` в jsdom с честным clamping `scrollTop`. */
function installGeometry(): void {
  const scrollTops = new WeakMap<Element, number>();
  const measure = (vp: Element) => {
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
        const start = y;
        for (const part of child.querySelectorAll<HTMLElement>('[data-feed-block]')) {
          const divider = part.querySelector('[data-divider-for]');
          const h = BLOCK_H + (divider ? DIVIDER_H : 0);
          boxes.set(part, { top: y, height: h });
          if (divider) boxes.set(divider, { top: y, height: DIVIDER_H });
          const row = part.querySelector('[data-message-id]');
          if (row) boxes.set(row, { top: y + (divider ? DIVIDER_H : 0), height: BLOCK_H });
          y += h;
        }
        boxes.set(child, { top: start, height: y - start });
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
        ? Math.max(VIEWPORT_H, measure(this).total)
        : 0;
    },
  });
  Object.defineProperty(Element.prototype, 'scrollTop', {
    configurable: true,
    get(this: Element) {
      const max = Math.max(
        0,
        (this as HTMLElement).scrollHeight - (this as HTMLElement).clientHeight,
      );
      return Math.min(scrollTops.get(this) ?? 0, max);
    },
    set(this: Element, value: number) {
      const max = Math.max(
        0,
        (this as HTMLElement).scrollHeight - (this as HTMLElement).clientHeight,
      );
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
    const vp = this.closest('[data-slot="message-scroller-viewport"]');
    const box = vp ? measure(vp).boxes.get(this) : undefined;
    if (vp && box) {
      const top = VIEWPORT_TOP + box.top - (vp as HTMLElement).scrollTop;
      return {
        top,
        bottom: top + box.height,
        height: box.height,
        left: 0,
        right: 400,
        width: 400,
      } as DOMRect;
    }
    return { top: 0, bottom: 0, height: 0, left: 0, right: 0, width: 0 } as DOMRect;
  });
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
  installGeometry();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ConversationPane — тёплый stale-кэш и фоновый рефеч (#1868)', () => {
  it('прочитанный чат из тёплого stale-кэша: прокрутка вверх во время isFetching не сбрасывается вниз после ответа рефеча', async () => {
    const conv = makeConv(100, 0);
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

    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } });
    client.setQueryData(chatKeys.conversations(), { items: [conv], nextCursor: null });
    client.setQueryData(chatKeys.messages(CONV), PAGE_100);

    render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <ConversationPane conversationId={CONV} conversation={conv} />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(document.querySelector('[data-message-id="w100"]')).not.toBeNull());
    const vp = document.querySelector('[data-slot="message-scroller-viewport"]') as HTMLElement;
    expect(vp.scrollTop).toBe(vp.scrollHeight - vp.clientHeight);

    // Пользователь прокрутил ленту вверх ДО завершения фонового рефеча.
    act(() => {
      vp.scrollTop = 1200;
      vp.dispatchEvent(new Event('scroll'));
    });

    // Фоновый рефеч завершается — позиция читателя обязана сохраниться, без отброса в дно.
    await act(async () => {
      resolveRefetch(PAGE_100);
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(vp.scrollTop).toBe(1200);
  });

  it('тёплый stale-кэш с 80 непрочитанными (w21 вне tailRange): после фонового рефеча встаёт на плашку', async () => {
    const conv = makeConv(20, 80);
    vi.mocked(api).mockImplementation(async (path: unknown) => {
      const url = String(path);
      if (url.includes('/messages')) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return PAGE_100;
      }
      if (url === '/chat/conversations') return { items: [conv], nextCursor: null };
      return { items: [], nextCursor: null };
    });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } });
    client.setQueryData(chatKeys.conversations(), { items: [conv], nextCursor: null });
    client.setQueryData(chatKeys.messages(CONV), {
      items: PAGE_100.items.slice(0, 80),
      nextCursor: 'cursor-older',
    });

    render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <ConversationPane conversationId={CONV} conversation={conv} />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(document.querySelector('[data-divider-for="w21"]')).not.toBeNull());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150));
    });

    const vp = document.querySelector('[data-slot="message-scroller-viewport"]') as HTMLElement;
    expect(document.querySelector('[data-divider-for="w21"]')).not.toBeNull();
    expect(vp.scrollTop).toBeLessThan(vp.scrollHeight - vp.clientHeight - 2000);
  });
});
