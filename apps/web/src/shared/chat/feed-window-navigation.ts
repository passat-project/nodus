import type { RefObject } from 'react';
import { flushSync } from 'react-dom';

import {
  clampWindow,
  sameRange,
  spacerPair,
  windowAround,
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

/** Исполнение, отложенное до монтажа цели (строки или хвоста ленты): проход
 *  геометрии хозяина (layout-эффект хука) зовёт `onReady` до отрисовки кадра. */
export interface PendingReveal {
  /** id сообщения цели либо `null`, когда ждём монтаж хвостового окна. */
  messageId: string | null;
  onReady: (row: HTMLElement | null) => void;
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
  'reveal' | 'revealTail' | 'restore' | 'mountAround' | 'isTailMounted' | 'scrollTarget'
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

  /** Окно вокруг блока с запасом `pad`, если нынешнее его не покрывает; null — менять нечего. */
  const windowAt = (index: number, pad = overscan()): FeedWindowRange | null => {
    const { range } = latest.current;
    const next = clampWindow(windowAroundBlock(table(), gapRef.current, index, pad));
    return sameRange(next, range) ? null : next;
  };

  /** Переставить окно: распорки — по последней таблице, тем же изменением. */
  const commitWindow = (next: FeedWindowRange): void => {
    const { keys } = latest.current;
    const gap = gapRef.current;
    setList({ keys, range: next, spacers: spacerPair(table(), next, gap), gap });
  };
  const reveal: FeedWindowApi['reveal'] = (messageId, onReady, overscanPx) => {
    const viewport = viewportRef.current;
    const place = locate(messageId);
    if (!viewport || !place) return false;
    const row = rowIn(viewport, messageId);
    if (overscanPx === undefined) {
      if (row) {
        onReady(row);
        settle();
        return true;
      }
      const next = windowAt(place.index);
      if (!next) return false; // блок отрисован, строки в нём нет
      pendingReveal.current = {
        messageId,
        onReady: (el) => {
          if (el) onReady(el);
        },
      };
      commitWindow(next);
      return true;
    }
    const { range } = latest.current;
    const pad = Math.max(overscan(), overscanPx);
    const required = clampWindow(windowAroundBlock(table(), gapRef.current, place.index, pad));
    // Текущее окно уже покрывает всю трассу подлёта вокруг цели.
    if (required.start >= range.start && required.end <= range.end) {
      if (!row) return false;
      onReady(row);
      settle();
      return true;
    }
    pendingReveal.current = {
      messageId,
      onReady: (el) => {
        if (el) onReady(el);
      },
    };
    commitWindow(required);
    return true;
  };

  /** Подготовить хвостовое окно ленты без `flushSync`: когда окно уже
   *  покрывает хвост с запасом `overscanPx` — зовёт `onReady` сразу, иначе
   *  коммитит расширенный хвост и вызывает `onReady` в `useLayoutEffect`. */
  const revealTail: FeedWindowApi['revealTail'] = (onReady, overscanPx) => {
    const { blocks, range } = latest.current;
    if (blocks.length === 0) return false;
    const viewport = viewportRef.current;
    const screen = viewport?.clientHeight || 900;
    const pad = overscanPx === undefined ? overscan() : Math.max(overscan(), overscanPx);
    const offsets = table();
    const gap = gapRef.current;
    const total = Math.max(0, (offsets[blocks.length] ?? 0) - gap);
    const required = clampWindow(
      windowAround(offsets, gap, Math.max(0, total - screen), screen, pad),
    );
    if (required.start >= range.start && required.end <= range.end) {
      onReady();
      settle();
      return true;
    }
    pendingReveal.current = { messageId: null, onReady: () => onReady() };
    commitWindow(required);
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
    pendingReveal.current = {
      messageId,
      onReady: (el) => {
        if (el) onReady(el);
      },
    };
    return true;
  };

  const mountAround: FeedWindowApi['mountAround'] = (messageId, overscanPx) => {
    const place = locate(messageId);
    if (!place) return false;
    if (overscanPx === undefined && place.inWindow) return true;
    const pad = overscanPx === undefined ? overscan() : Math.max(overscan(), overscanPx);
    const next = windowAt(place.index, pad);
    if (!next) return true;
    flushSync(() => commitWindow(next));
    return true;
  };

  const isTailMounted: FeedWindowApi['isTailMounted'] = () => {
    const { blocks, range } = latest.current;
    return blocks.length === 0 || range.end >= blocks.length;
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

  return { reveal, revealTail, restore, mountAround, isTailMounted, scrollTarget, commitWindow };
}
