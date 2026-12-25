import { vi } from 'vitest';
import type { ChatMessage, ConversationListItem } from '@nodus/contracts';

export const TEST_BLOCK_H = 60;
export const TEST_DIVIDER_H = 34;
export const TEST_VIEWPORT_H = 600;
export const TEST_VIEWPORT_TOP = 100;

/** Заглушка ResizeObserver / IntersectionObserver для jsdom-тестов `ConversationPane`. */
export class FeedObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

/** Сообщение беседы от разных авторов, чтобы каждый блок был отдельной серией. */
export function makeTestMessage(
  conversationId: string,
  seq: number,
  prefix: string,
  authorId = `a-${seq % 5}`,
): ChatMessage {
  return {
    id: `${prefix}${seq}`,
    conversationId,
    seq,
    clientMessageId: `client-${prefix}${seq}`,
    author: { id: authorId, displayName: `Автор ${authorId}`, avatarUrl: null },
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
  };
}

/** Строка беседы с заданным порогом прочтения и числом непрочитанных. */
export function makeTestConversation(
  id: string,
  title: string,
  lastMessage: ChatMessage,
  myLastReadSeq: number,
  unreadCount: number,
  pinned = false,
): ConversationListItem {
  return {
    id,
    type: 'group',
    title,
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
    lastMessage,
    lastActivityAt: '2026-12-25T09:00:00Z',
    unreadCount,
    unread: { urgent: 0, important: 0, normal: unreadCount, quiet: 0 },
    myLastReadSeq,
    pinned,
    muted: false,
    snoozed: false,
  } as unknown as ConversationListItem;
}

/** Быстрый поиск первого потомка с атрибутом без CSS-парсера `nwsapi` jsdom (убирает O(N²) тормоза в замерах). */
function findFirstWithAttr(root: Element, attr: string, value?: string): Element | null {
  const stack: Element[] = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (value === undefined ? node.hasAttribute(attr) : node.getAttribute(attr) === value) {
      return node;
    }
    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      stack.push(node.children[i]!);
    }
  }
  return null;
}

/**
 * Быстрая геометрия вьюпорта `MessageScroller` в jsdom: за один проход считает
 * `total` и позиции блоков/плашек с браузерным clamping `scrollTop` (#1868).
 */
export function installFeedTestGeometry(): void {
  const scrollTops = new WeakMap<Element, number>();
  const measureContent = (vp: Element) => {
    const group = findFirstWithAttr(vp, 'data-slot', 'message-group');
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
        boxes.set(child, { top: y, height: TEST_BLOCK_H });
        y += TEST_BLOCK_H;
      } else if (child.getAttribute('data-slot') === 'message-run-group') {
        const groupStart = y;
        for (const part of Array.from(child.children) as HTMLElement[]) {
          if (!part.hasAttribute('data-feed-block')) continue;
          const divider = findFirstWithAttr(part, 'data-divider-for');
          const h = TEST_BLOCK_H + (divider ? TEST_DIVIDER_H : 0);
          boxes.set(part, { top: y, height: h });
          if (divider) boxes.set(divider, { top: y, height: TEST_DIVIDER_H });
          const row = findFirstWithAttr(part, 'data-message-id');
          if (row)
            boxes.set(row, { top: y + (divider ? TEST_DIVIDER_H : 0), height: TEST_BLOCK_H });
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
      return this.getAttribute('data-slot') === 'message-scroller-viewport' ? TEST_VIEWPORT_H : 0;
    },
  });
  Object.defineProperty(Element.prototype, 'scrollHeight', {
    configurable: true,
    get(this: Element) {
      return this.getAttribute('data-slot') === 'message-scroller-viewport'
        ? Math.max(TEST_VIEWPORT_H, measureContent(this).total)
        : 0;
    },
  });
  Object.defineProperty(Element.prototype, 'scrollTop', {
    configurable: true,
    get(this: Element) {
      if (this.getAttribute('data-slot') !== 'message-scroller-viewport') return 0;
      const max = Math.max(0, measureContent(this).total - TEST_VIEWPORT_H);
      return Math.min(scrollTops.get(this) ?? 0, max);
    },
    set(this: Element, value: number) {
      if (this.getAttribute('data-slot') !== 'message-scroller-viewport') return;
      const max = Math.max(0, measureContent(this).total - TEST_VIEWPORT_H);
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
        top: TEST_VIEWPORT_TOP,
        bottom: TEST_VIEWPORT_TOP + TEST_VIEWPORT_H,
        height: TEST_VIEWPORT_H,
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
    const st = Math.min(scrollTops.get(vp) ?? 0, Math.max(0, measured.total - TEST_VIEWPORT_H));
    const top = TEST_VIEWPORT_TOP + box.top - st;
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
