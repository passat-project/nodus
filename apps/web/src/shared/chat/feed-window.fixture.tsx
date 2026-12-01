import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render } from '@testing-library/react';
import { createElement, useLayoutEffect, type ReactNode } from 'react';
import type { ChatMessage } from '@nodus/contracts';

import { FeedWindowBlocks } from './feed-window-blocks.js';
import { resetHeightMemory } from './feed-window-heights.js';
import { useFeedWindow, type FeedBlock } from './use-feed-window.js';
import type { FeedWindowApi } from './use-feed-window.js';
import { useHistoryLoader } from './use-history-loader.js';

/**
 * Стенд ленты с окном (#1134): jsdom не считает layout. Модель раскладки читает
 * РЕАЛЬНУЮ структуру DOM стенда (сентинел, распорки, блоки окна, метка
 * просмотров) и живые высоты распорок из `style` — как браузер. Экранное
 * положение элемента — координата контента минус прокрутка; `scrollTop`
 * режется по высоте прокрутки — тоже как в браузере (порядок «распорки →
 * сдвиг» проверяется честно).
 *
 * Зазор колонки лежит в раскладке (`row-gap` на колонке) — окно меряет его
 * само; `declaredGap` — что хост передал пропом до замера (по умолчанию то же).
 *
 * `LayoutReader` — чужой читатель геометрии: в ленте догон входящих меряет
 * высоту своим layout-эффектом РАНЬШЕ окна; браузер считает раскладку сразу
 * после коммита, и если убранные блоки ещё не заменены распоркой — прокрутка
 * режется по провалившейся высоте (5 548 → 1 188 за кадр, Chromium 156).
 *
 * Блок — `rows` рядов по ROW_H с зазором колонки; `extraOf` — дополнительная
 * высота блока (дата-чип, картинка). Кадры (rAF) и ResizeObserver — ручные.
 */

export const ROW_H = 40;
export const SENTINEL_H = 20;
export const VIEWS_H = 24;
export const GAP = 12;
/** Верх вьюпорта на странице (px) — над лентой шапка приложения. */
export const VIEWPORT_TOP = 150;
export const CONV = '11111111-1111-4111-8111-111111111111';

type Box = { top: number; height: number };

export class FeedLayout {
  /** Дополнительная высота блока над его рядами (дата-чип, картинка). */
  readonly extraOf = new Map<string, number>();
  /** Зазор, переданный хостом пропом (до замера колонки). */
  readonly declaredGap: number;
  /** Верх вьюпорта на странице (px): в приложении над лентой шапка, и rect
   *  элементов приходит в координатах СТРАНИЦЫ — как в браузере. */
  readonly viewportTop: number;
  scrollTop = 0;
  viewportHeight = 600;
  /** Высота контента по последней раскладке. */
  contentHeight = 0;
  private root: Element | null = null;
  private viewport: Element | null = null;
  private static count = 0;

  /** scope — свой на каждый стенд: память высот окна живёт в модуле. */
  constructor(
    readonly gap = GAP,
    readonly scope = `stand-${FeedLayout.count++}`,
    declaredGap = gap,
    viewportTop = VIEWPORT_TOP,
  ) {
    this.declaredGap = declaredGap;
    this.viewportTop = viewportTop;
  }

  attach = (root: Element | null): void => {
    this.root = root;
  };

  setViewport(element: Element): void {
    this.viewport = element;
  }

  owns(element: Element): boolean {
    return element === this.viewport || (this.root !== null && this.root.contains(element));
  }

  /** Браузер посчитал раскладку: прокрутка режется по высоте прокрутки. */
  layout(): void {
    this.measure();
    const max = Math.max(0, this.contentHeight - this.viewportHeight);
    this.scrollTop = Math.min(Math.max(0, this.scrollTop), max);
  }

  private heightOf(element: HTMLElement): number {
    if (element.hasAttribute('data-feed-sentinel')) return SENTINEL_H;
    if (element.hasAttribute('data-views')) return VIEWS_H;
    if (element.hasAttribute('data-feed-spacer')) {
      return Number.parseFloat(element.style.height) || 0;
    }
    const extra = this.extraOf.get(element.getAttribute('data-feed-block') ?? '') ?? 0;
    const rows = element.querySelectorAll('[data-message-id]').length;
    return rows > 0 ? rows * ROW_H + (rows - 1) * this.gap + extra : extra;
  }

  /** Раскладка детей корня контента: верх от начала контента. */
  measure(): Map<Element, Box> {
    const boxes = new Map<Element, Box>();
    const children = this.root ? ([...this.root.children] as HTMLElement[]) : [];
    let y = 0;
    children.forEach((child) => {
      y += Number.parseFloat(child.style.marginTop) || 0;
      const height = this.heightOf(child);
      boxes.set(child, { top: y, height });
      y += height + this.gap;
    });
    this.contentHeight = children.length > 0 ? y - this.gap : 0;
    return boxes;
  }

  rectOf(element: Element): DOMRect {
    if (element === this.viewport) return rect(this.viewportTop, this.viewportHeight);
    const boxes = this.measure();
    const box = boxes.get(element as HTMLElement);
    if (box) return rect(box.top - this.scrollTop + this.viewportTop, box.height);
    // Ряд внутри блока: ряды одна под другой с зазором колонки.
    const block = element.closest('[data-feed-block]');
    const blockBox = block ? boxes.get(block as HTMLElement) : undefined;
    const rows = block ? [...block.querySelectorAll('[data-message-id]')] : [];
    const index = rows.indexOf(element);
    if (blockBox && index >= 0) {
      return rect(
        blockBox.top + index * (ROW_H + this.gap) - this.scrollTop + this.viewportTop,
        ROW_H,
      );
    }
    return rect(-this.scrollTop + this.viewportTop, 0);
  }

  /** Экранное (от верхнего края вьюпорта) положение элемента; null — нет в DOM. */
  screenTopOf(element: Element | null): number | null {
    return element ? this.rectOf(element).top - this.viewportTop : null;
  }

  /** Экранное положение элемента по селектору; null — нет в DOM. */
  screenTop(selector: string): number | null {
    const element = this.root?.querySelector(selector);
    return this.screenTopOf(element ?? null);
  }

  /** Первый видимый ряд (низ ниже верхнего края экрана). */
  firstVisibleRow(): string | null {
    for (const row of this.root?.querySelectorAll('[data-message-id]') ?? []) {
      if (this.rectOf(row).bottom > this.viewportTop) return row.getAttribute('data-message-id');
    }
    return null;
  }
}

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

const layouts = new Set<FeedLayout>();
const nativeRect = Element.prototype.getBoundingClientRect;
Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
  for (const layout of layouts) if (layout.owns(this)) return layout.rectOf(this);
  return nativeRect.call(this);
};

/** Кадры (rAF) стенда исполняются вручную — внутри act вызывающего. */
const frames = new Map<number, FrameRequestCallback>();
let frameHandle = 0;
Object.defineProperty(globalThis, 'requestAnimationFrame', {
  value: (callback: FrameRequestCallback): number => {
    frames.set(++frameHandle, callback);
    return frameHandle;
  },
  writable: true,
  configurable: true,
});
Object.defineProperty(globalThis, 'cancelAnimationFrame', {
  value: (handle: number): void => {
    frames.delete(handle);
  },
  writable: true,
  configurable: true,
});
export function runFrames(): void {
  const pending = [...frames.values()];
  frames.clear();
  for (const callback of pending) callback(0);
}

export class ResizeObserverStub {
  static readonly instances = new Set<ResizeObserverStub>();
  constructor(readonly callback: () => void) {
    ResizeObserverStub.instances.add(this);
  }
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {
    ResizeObserverStub.instances.delete(this);
  }
}
Object.defineProperty(globalThis, 'ResizeObserver', {
  value: ResizeObserverStub,
  configurable: true,
});
/** Браузер пересчитал размеры после раскладки — внутри act вызывающего. */
export function emitResize(): void {
  for (const observer of [...ResizeObserverStub.instances]) observer.callback();
}

export class IntersectionObserverStub {
  static last: IntersectionObserverStub | null = null;
  private readonly targets = new Set<Element>();
  constructor(private readonly callback: (entries: { isIntersecting: boolean }[]) => void) {
    IntersectionObserverStub.last = this;
  }
  observe(target: Element): void {
    this.targets.add(target);
  }
  unobserve(): void {}
  disconnect(): void {}
  /** Сентинел пересёк границу зоны: true — вошёл в неё. */
  emit(isIntersecting: boolean): void {
    this.callback([...this.targets].map(() => ({ isIntersecting })));
  }
}
Object.defineProperty(globalThis, 'IntersectionObserver', {
  value: IntersectionObserverStub,
  configurable: true,
});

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

/** Блок из `rows` рядов: ключ и id рядов — по `id`. */
export function block(id: string, rows = 1): FeedBlock {
  const messageIds = Array.from({ length: rows }, (_, i) => (rows === 1 ? id : `${id}:${i}`));
  return {
    key: id,
    messageIds,
    node: createElement(
      'div',
      null,
      ...messageIds.map((messageId) =>
        createElement('div', { key: messageId, 'data-message-id': messageId }),
      ),
    ),
  };
}
export const blocksOf = (...ids: string[]): FeedBlock[] => ids.map((id) => block(id));
/** Имена блоков `b<from>` … `b<to - 1>`. */
export const ids = (from: number, to: number): string[] =>
  Array.from({ length: to - from }, (_, i) => `b${from + i}`);

/** Доступ теста к механике смонтированной ленты. */
export const probe: { window: FeedWindowApi | null; loadOlder: (() => Promise<boolean>) | null } = {
  window: null,
  loadOlder: null,
};
export const never = (): Promise<boolean> => new Promise<boolean>(() => {});

interface LoaderOptions {
  items: ChatMessage[];
  hasMore: boolean;
  onLoadMore: () => Promise<boolean>;
}

interface StandProps {
  blocks: FeedBlock[];
  layout: FeedLayout;
  viewportRef: { current: HTMLDivElement };
  loader?: LoaderOptions;
}

/** Пустой список сообщений стенда без догрузки — стабильная ссылка. */
const NO_ITEMS: ChatMessage[] = [];

/** Чужой читатель геометрии: раскладка считается сразу после коммита, раньше
 *  эффектов хозяина ленты (эффекты детей идут первыми). */
function LayoutReader({ layout }: { layout: FeedLayout }) {
  useLayoutEffect(() => layout.layout());
  return null;
}

function FeedStand({ blocks, layout, viewportRef, loader }: StandProps) {
  const feedWindow = useFeedWindow({
    scope: layout.scope,
    blocks,
    gap: layout.declaredGap,
    viewportRef,
  });
  probe.window = feedWindow.api;
  // Хук догрузки — всегда (правило хуков): без loader-опции он выключен и
  // даёт ленте только сентинел — как настоящая лента.
  const history = useHistoryLoader({
    conversationId: CONV,
    viewportRef,
    hasMore: loader?.hasMore ?? false,
    items: loader?.items ?? NO_ITEMS,
    enabled: loader !== undefined,
    loadMore: loader?.onLoadMore,
  });
  probe.loadOlder = loader ? history.loadOlder : null;
  return createElement(
    'div',
    { ref: layout.attach, style: { rowGap: `${layout.gap}px` } },
    createElement(LayoutReader, { layout }),
    history.topSentinel,
    createElement(FeedWindowBlocks, { window: feedWindow, blocks }),
    createElement('div', { 'data-views': '' }),
  );
}

function withClient(node: ReactNode): ReactNode {
  return createElement(
    QueryClientProvider,
    { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
    node,
  );
}

/** Стенд: вьюпорт в документе, внутри — сентинел, окно ленты, метка просмотров.
 *  `keepHeights` — не стирать память высот (повторное открытие той же ленты). */
export function mountFeed(
  layout: FeedLayout,
  initial: FeedBlock[],
  loader?: LoaderOptions,
  keepHeights = false,
) {
  // Память высот — модульная: без сброса стартовый хвост зависел бы от порядка тестов.
  if (!keepHeights) resetHeightMemory();
  layouts.add(layout);
  const viewport = document.createElement('div'); // HTMLDivElement
  layout.setViewport(viewport);
  Object.defineProperty(viewport, 'clientHeight', { get: () => layout.viewportHeight });
  Object.defineProperty(viewport, 'scrollHeight', {
    get: () => {
      layout.measure();
      return layout.contentHeight;
    },
  });
  Object.defineProperty(viewport, 'scrollTop', {
    get: () => layout.scrollTop,
    // Как в браузере: прокрутка режется по высоте прокрутки.
    set: (value: number) => {
      layout.measure();
      const max = Math.max(0, layout.contentHeight - layout.viewportHeight);
      layout.scrollTop = Math.min(Math.max(0, value), max);
    },
    configurable: true,
  });
  const container = document.createElement('div');
  viewport.append(container);
  document.body.append(viewport);
  const viewportRef = { current: viewport };
  const draw = (blocks: FeedBlock[], next?: LoaderOptions): void => {
    rerender(
      withClient(createElement(FeedStand, { blocks, layout, viewportRef, loader: next ?? loader })),
    );
  };
  const { rerender } = render(
    withClient(createElement(FeedStand, { blocks: initial, layout, viewportRef, loader })),
    { container },
  );
  return {
    viewport,
    renderBlocks: draw,
    /** Читатель докрутил: прокрутка, событие и кадр окна — внутри act. */
    scrollTo: (value: number): void => {
      act(() => {
        viewport.scrollTop = value;
        viewport.dispatchEvent(new Event('scroll'));
        runFrames();
      });
    },
    /** Браузер прислал событие прокрутки после программной правки — внутри act. */
    settle: (): void => {
      act(() => {
        viewport.dispatchEvent(new Event('scroll'));
        runFrames();
      });
    },
    /** Браузер пересчитал размеры после раскладки — внутри act. */
    resize: (): void => {
      act(() => {
        emitResize();
        runFrames();
      });
    },
  };
}

export function resetFeed(): void {
  probe.window = null;
  probe.loadOlder = null;
  cleanup();
  document.body.innerHTML = '';
  ResizeObserverStub.instances.clear();
  frames.clear();
  IntersectionObserverStub.last = null;
}
