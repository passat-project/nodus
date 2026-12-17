import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render } from '@testing-library/react';
import { createElement, useLayoutEffect, type ReactNode } from 'react';
import type { ChatMessage } from '@nodus/contracts';

import {
  clearFrames,
  emitResize,
  FeedLayout,
  IntersectionObserverStub,
  ResizeObserverStub,
  runFrames,
  trackLayout,
} from './feed-layout.js';
import { FeedWindowBlocks } from './feed-window-blocks.js';
import { resetHeightMemory } from './feed-window-heights.js';
import { useFeedWindow, type FeedBlock } from './use-feed-window.js';
import type { FeedWindowApi } from './use-feed-window.js';
import { useHistoryLoader } from './use-history-loader.js';

/**
 * Стенд ленты с окном (#1134) на модели раскладки `feed-layout.ts`: вьюпорт в
 * документе, внутри — сентинел, окно ленты и метка просмотров. Зазор колонки
 * лежит в раскладке (`row-gap` на колонке) — окно меряет его само;
 * `declaredGap` — что хост передал пропом до замера (по умолчанию то же).
 *
 * `LayoutReader` — чужой читатель геометрии: в ленте догон входящих меряет
 * высоту своим layout-эффектом РАНЬШЕ окна; браузер считает раскладку сразу
 * после коммита, и если убранные блоки ещё не заменены распоркой — прокрутка
 * режется по провалившейся высоте (5 548 → 1 188 за кадр, Chromium 156).
 */

export const CONV = '11111111-1111-4111-8111-111111111111';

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
/** Блок-пост с полосой обсуждения (`[data-thread-strip]`) под рядом. */
export function stripBlock(id: string): FeedBlock {
  return {
    key: id,
    messageIds: [id],
    node: createElement(
      'div',
      { 'data-message-id': id },
      createElement('div', { 'data-thread-strip': '' }),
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
  /** Идентификатор корня треда, если стенд имитирует ленту треда (#1089). */
  threadRootId?: string | null;
}

interface StandProps {
  blocks: FeedBlock[];
  layout: FeedLayout;
  viewportRef: { current: HTMLDivElement };
  loader?: LoaderOptions;
  pinBottom?: boolean;
  holdStrip?: { messageId: string; epoch: number } | null;
}

/** Пустой список сообщений стенда без догрузки — стабильная ссылка. */
const NO_ITEMS: ChatMessage[] = [];

function FeedStand({ blocks, layout, viewportRef, loader, pinBottom, holdStrip }: StandProps) {
  const feedWindow = useFeedWindow({
    scope: layout.scope,
    blocks,
    gap: layout.declaredGap,
    viewportRef,
    pinBottom,
    holdStrip,
  });
  probe.window = feedWindow.api;
  // Хук догрузки — всегда (правило хуков): без loader-опции он выключен и
  // даёт ленте только сентинел — как настоящая лента.
  const history = useHistoryLoader({
    conversationId: CONV,
    threadRootId: loader?.threadRootId ?? null,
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

/** Чужой читатель геометрии: раскладка считается сразу после коммита, раньше
 *  эффектов хозяина ленты (эффекты детей идут первыми). */
function LayoutReader({ layout }: { layout: FeedLayout }) {
  useLayoutEffect(() => layout.layout());
  return null;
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
  pinBottom = false,
) {
  // Память высот — модульная: без сброса стартовый хвост зависел бы от порядка тестов.
  if (!keepHeights) resetHeightMemory();
  trackLayout(layout);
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
  let currentBlocks = initial;
  let currentLoader = loader;
  let currentHold: { messageId: string; epoch: number } | null = null;
  let holdEpoch = 0;
  const draw = (blocks: FeedBlock[], next?: LoaderOptions): void => {
    currentBlocks = blocks;
    if (next !== undefined) currentLoader = next;
    rerender(
      withClient(
        createElement(FeedStand, {
          blocks,
          layout,
          viewportRef,
          loader: currentLoader,
          pinBottom,
          holdStrip: currentHold,
        }),
      ),
    );
  };
  const { rerender } = render(
    withClient(
      createElement(FeedStand, { blocks: initial, layout, viewportRef, loader, pinBottom }),
    ),
    { container },
  );
  return {
    viewport,
    renderBlocks: draw,
    /** Включить/снять удержание полосы треда поста (как смена openThreadId). */
    holdStrip: (messageId: string | null): void => {
      holdEpoch += 1;
      currentHold = messageId ? { messageId, epoch: holdEpoch } : null;
      act(() => draw(currentBlocks));
    },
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
  clearFrames();
  IntersectionObserverStub.last = null;
}
