import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { createElement, useCallback, type ReactNode } from 'react';
import type { ChatMessage } from '@nodus/contracts';

import { useHistoryLoader } from './use-history-loader.js';

/**
 * Стенд хука догрузки истории: jsdom не считает layout и не знает
 * IntersectionObserver. Геометрия ленты — модель в координатах КОНТЕНТА (верх
 * строки от начала контента), экранное положение считается от неё и scrollTop;
 * пересечение зоны — ручной вызов. Вынесен, чтобы файлы тестов были ≤ 300 строк.
 */

export interface IOEntry {
  target: Element;
  isIntersecting: boolean;
}

export class IntersectionObserverStub {
  static last: IntersectionObserverStub | null = null;
  private readonly targets = new Set<Element>();
  constructor(private readonly callback: (entries: IOEntry[]) => void) {
    IntersectionObserverStub.last = this;
  }
  observe(target: Element): void {
    this.targets.add(target);
  }
  unobserve(): void {}
  disconnect(): void {}
  /** Сентинел пересёк границу зоны: true — вошёл в неё. */
  emit(isIntersecting: boolean): void {
    this.callback([...this.targets].map((target) => ({ target, isIntersecting })));
  }
}
Object.defineProperty(globalThis, 'IntersectionObserver', {
  value: IntersectionObserverStub,
  configurable: true,
});

export const CONV = '11111111-1111-4111-8111-111111111111';
/** Высота строки, px. */
export const ROW_H = 40;
export const SENTINEL_H = 20;

export const m = (id: string): ChatMessage => ({
  id,
  conversationId: CONV,
  seq: 0,
  clientMessageId: id,
  author: { id: 'u1', displayName: 'Автор', avatarUrl: null },
  text: `текст ${id}`,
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
  createdAt: '2026-10-07T10:00:00Z',
});

export function rect(top: number, height: number): DOMRect {
  return {
    top,
    bottom: top + height,
    left: 0,
    right: 0,
    width: 0,
    height,
    x: 0,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

/**
 * Геометрия ленты: верх строк и сентинела от начала КОНТЕНТА. По умолчанию
 * сентинел далеко за пределами зоны предзапроса — тесты компенсации не зависят
 * от триггера; тесты догрузки ставят его на `0` (первый элемент ленты).
 */
export class FeedLayout {
  readonly topById = new Map<string, number>();
  sentinelTop = 10_000;
  scrollTop = 0;
  viewportHeight = 600;

  /** Строки одна под другой от верха контента. */
  constructor(...ids: string[]) {
    ids.forEach((id, index) => this.topById.set(id, ROW_H * index));
  }

  /** Экранное положение элемента: контентная координата минус прокрутка. */
  screen(contentTop: number): number {
    return contentTop - this.scrollTop;
  }

  /** Преппенд страницы: новые строки сверху, прежние — ниже на высоту страницы. */
  prepend(...ids: string[]): void {
    const height = ids.length * ROW_H;
    for (const [id, top] of this.topById) this.topById.set(id, top + height);
    ids.forEach((id, index) => this.topById.set(id, ROW_H * index));
  }

  /** Чужой рост: строка стала выше на delta — всё ниже неё по контенту уезжает. */
  grow(id: string, delta: number): void {
    const edge = this.topById.get(id);
    if (edge === undefined) return;
    for (const [rowId, top] of this.topById) {
      if (top > edge) this.topById.set(rowId, top + delta);
    }
  }

  bindRow(id: string) {
    return (element: HTMLDivElement | null): void => {
      if (element) {
        element.getBoundingClientRect = () => rect(this.screen(this.topById.get(id) ?? 0), ROW_H);
      }
    };
  }
}

export function fakeViewport(layout: FeedLayout): HTMLDivElement {
  const el = document.createElement('div');
  Object.defineProperty(el, 'clientHeight', { get: () => layout.viewportHeight });
  el.getBoundingClientRect = () => rect(0, layout.viewportHeight);
  Object.defineProperty(el, 'scrollTop', {
    get: () => layout.scrollTop,
    set: (value: number) => {
      layout.scrollTop = Math.max(0, value);
    },
    configurable: true,
  });
  return el;
}

function withClient(node: ReactNode): ReactNode {
  return createElement(
    QueryClientProvider,
    { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
    node,
  );
}

interface HarnessProps {
  items: ChatMessage[];
  hasMore: boolean;
  /** Непустой ключ пересоздаёт DOM строк — серии пересобрались, React перевставил узлы. */
  remountKey: string;
  onLoadMore: () => Promise<boolean>;
  viewport: HTMLDivElement;
  layout: FeedLayout;
}

/** Доступ теста к `loadOlder` смонтированного хука. */
export const probe: { loadOlder: (() => Promise<boolean>) | null } = { loadOlder: null };

export const never = (): Promise<boolean> => new Promise<boolean>(() => {});

function HistoryHarness({
  items,
  hasMore,
  remountKey,
  onLoadMore,
  viewport,
  layout,
}: HarnessProps) {
  const stableLoadMore = useCallback(onLoadMore, [onLoadMore]);
  const { topSentinel, loadOlder } = useHistoryLoader({
    conversationId: CONV,
    viewportRef: { current: viewport },
    hasMore,
    items,
    loadMore: stableLoadMore,
  });
  probe.loadOlder = loadOlder;
  return createElement(
    'div',
    null,
    topSentinel,
    ...items.map((message) =>
      createElement('div', {
        key: `${remountKey}${message.id}`,
        'data-message-id': message.id,
        ref: layout.bindRow(message.id),
      }),
    ),
  );
}

/** Стенд: вьюпорт в документе, строки внутри него, сентинел — первый ребёнок. */
export function mountFeed(
  layout: FeedLayout,
  initial: ChatMessage[],
  onLoadMore: () => Promise<boolean>,
  hasMore = true,
) {
  const viewport = fakeViewport(layout);
  const container = document.createElement('div');
  viewport.append(container);
  document.body.append(viewport);
  const renderItems = (items: ChatMessage[], remountKey = '', nextHasMore = hasMore): void => {
    rerender(
      withClient(
        createElement(HistoryHarness, {
          items,
          hasMore: nextHasMore,
          remountKey,
          onLoadMore,
          viewport,
          layout,
        }),
      ),
    );
  };
  const { rerender } = render(
    withClient(
      createElement(HistoryHarness, {
        items: initial,
        hasMore,
        remountKey: '',
        onLoadMore,
        viewport,
        layout,
      }),
    ),
    { container },
  );
  // Стенд рендерит обёртку (первый ребёнок контейнера), сентинел — её первый ребёнок.
  const sentinel = container.firstElementChild?.firstElementChild as HTMLElement;
  sentinel.getBoundingClientRect = () => rect(layout.screen(layout.sentinelTop), SENTINEL_H);
  return { renderItems, viewport };
}
