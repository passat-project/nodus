import type { RefObject } from 'react';
import { flushSync } from 'react-dom';

import {
  clampWindow,
  sameRange,
  spacerPair,
  windowAroundBlock,
  type FeedWindowRange,
} from './feed-window-core.js';
import type { WindowState } from './feed-window-blocks.js';
import { rowIn, type BlockEls, type FeedSnapshot } from './feed-window-geometry.js';
import type { FeedList, FeedWindowApi } from './feed-window-types.js';

/**
 * Окно ленты по ЦЕЛИ (#1134, #1135): прыжок к сообщению, восстановление места
 * чтения, дотяжка перелёта и цель перелёта по таблице высот. Хук
 * (use-feed-window.tsx) держит состояние и проход геометрии «окно следует за
 * экраном»; здесь — только решение «куда поставить окно, чтобы строка цели
 * оказалась в DOM». Доступ к состоянию — через ссылки и устойчивые колбэки,
 * поэтому объект навигации строится один раз.
 */

/** Исполнение, отложенное до монтажа строки цели: проход геометрии хозяина
 *  (layout-эффект хука) зовёт `onReady` строкой. */
export interface PendingReveal {
  messageId: string;
  onReady: (row: HTMLElement) => void;
}

export interface FeedNavigationAccess {
  viewportRef: RefObject<HTMLElement | null>;
  /** Список и окно последнего рендера. */
  latest: RefObject<FeedList>;
  /** Таблица прошлой геометрии. */
  snapshot: RefObject<FeedSnapshot | null>;
  gapRef: RefObject<number>;
  blockEls: RefObject<BlockEls>;
  pendingReveal: RefObject<PendingReveal | null>;
  /** Таблица высот по памяти измерений и оценке — предсказание распорок (без
   *  побочных эффектов). */
  predict: (keys: readonly string[]) => Float64Array;
  overscan: () => number;
  /** Переснять якорь по живой прокрутке. */
  settle: () => void;
  /** Состояние окна (React): диапазон встаёт вместе с распорками. */
  setList: (next: WindowState) => void;
}

/** Окно по цели; `commitWindow` — обвязке хука: экран ушёл от окна. */
export type FeedNavigation = Pick<
  FeedWindowApi,
  'reveal' | 'restore' | 'mountAround' | 'scrollTarget'
> & {
  /** Переставить окно к диапазону: распорки — по последней таблице высот, тем
   *  же изменением (вызывается обвязкой под `flushSync`). */
  commitWindow(next: FeedWindowRange): void;
};

export function createFeedNavigation(access: FeedNavigationAccess): FeedNavigation {
  const {
    viewportRef,
    latest,
    snapshot,
    gapRef,
    blockEls,
    pendingReveal,
    predict,
    overscan,
    settle,
    setList,
  } = access;

  /** Блок сообщения: индекс и отрисован ли он (в окне); null — сообщения нет. */
  const locate = (messageId: string): { index: number; inWindow: boolean } | null => {
    const { blockOfMessage, keyIndex, range } = latest.current;
    const key = blockOfMessage.get(messageId);
    const index = key ? keyIndex.get(key) : undefined;
    if (index === undefined) return null;
    return { index, inWindow: index >= range.start && index < range.end };
  };

  /** Последняя таблица высот; её ещё нет — предсказание по памяти измерений. */
  const table = (): Float64Array => snapshot.current?.offsets ?? predict(latest.current.keys);

  /** Окно вокруг блока, если нынешнее его не держит; null — менять нечего. */
  const windowAt = (index: number): FeedWindowRange | null => {
    const { range } = latest.current;
    const next = clampWindow(windowAroundBlock(table(), gapRef.current, index, overscan()));
    return sameRange(next, range) ? null : next;
  };

  /** Переставить окно: распорки — по последней таблице, тем же изменением. */
  const commitWindow = (next: FeedWindowRange): void => {
    const { keys } = latest.current;
    const gap = gapRef.current;
    setList({ keys, range: next, spacers: spacerPair(table(), next, gap), gap });
  };
  const reveal: FeedWindowApi['reveal'] = (messageId, onReady) => {
    const viewport = viewportRef.current;
    const place = locate(messageId);
    if (!viewport || !place) return false;
    const row = rowIn(viewport, messageId);
    if (row) {
      onReady(row);
      settle();
      return true;
    }
    const next = windowAt(place.index);
    if (!next) return false; // блок отрисован, строки в нём нет
    pendingReveal.current = { messageId, onReady };
    commitWindow(next);
    return true;
  };

  /** Исполнение — в layout-эффекте хозяина: проход геометрии, затем `onReady`.
   *  К этому моменту провайдер прокрутки уже применил свой дефолт —
   *  восстановление места ставит прокрутку последним. */
  const restore: FeedWindowApi['restore'] = (messageId, onReady) => {
    const place = locate(messageId);
    if (!place) return false;
    const viewport = viewportRef.current;
    if (!viewport || !rowIn(viewport, messageId)) {
      // Ссылка на вьюпорт привязана, а строки в отрисованном блоке нет —
      // цели нет. Не привязана (якорь в том же коммите, раньше ленты) — строку
      // найдёт проход геометрии.
      if (viewport && place.inWindow) return false;
      const next = windowAt(place.index);
      if (next) commitWindow(next);
    }
    pendingReveal.current = { messageId, onReady };
    return true;
  };

  const mountAround: FeedWindowApi['mountAround'] = (messageId) => {
    const place = locate(messageId);
    if (!place) return false;
    if (place.inWindow) return true; // блок уже отрисован и измерен
    const next = windowAt(place.index);
    if (!next) return true;
    flushSync(() => commitWindow(next));
    return true;
  };

  const scrollTarget: FeedWindowApi['scrollTarget'] = (messageId, options) => {
    const viewport = viewportRef.current;
    const { blocks, keys, blockOfMessage, keyIndex } = latest.current;
    const key = blockOfMessage.get(messageId);
    const index = key ? keyIndex.get(key) : undefined;
    if (!viewport || index === undefined) return null;
    // Смещение ряда внутри блока и его высота — по живому элементу, если
    // блок отрисован; скрытый блок начинается неточно (оценка высоты).
    let inner = 0;
    let height = 0;
    const el = key ? blockEls.current.get(key) : undefined;
    const row = el ? rowIn(el, messageId) : null;
    if (el && row) {
      inner = row.getBoundingClientRect().top - el.getBoundingClientRect().top;
      height = row.getBoundingClientRect().height;
    }
    const current = snapshot.current;
    const fresh = current !== null && current.offsets.length === blocks.length + 1;
    const offsets = fresh ? current.offsets : predict(keys);
    const rowTop = (offsets[index] ?? 0) + inner + (fresh ? current.header : 0);
    const desired =
      options.align === 'start'
        ? rowTop - (options.margin ?? 0)
        : rowTop - (viewport.clientHeight - height) / 2;
    const max = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    return Math.min(Math.max(desired, 0), max);
  };

  return { reveal, restore, mountAround, scrollTarget, commitWindow };
}
