import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type RefCallback,
  type RefObject,
} from 'react';

import { subscribeFeedAppendEnd } from './feed-enter-motion.js';
import type { BlockEls } from './feed-window-geometry.js';
import { pruneToKeys, type FeedWindowRange } from './feed-window-core.js';
import { isScrollAnimating } from './scroll-owner.js';

/** Стабильные ref-колбэки блоков окна с очисткой при сдвиге ключей. */
export function useFeedBlockRefs(
  blockEls: RefObject<Map<string, HTMLElement>>,
  keyIndex: ReadonlyMap<string, number>,
): (key: string) => RefCallback<HTMLDivElement> {
  const refCallbacks = useRef(new Map<string, RefCallback<HTMLDivElement>>());
  const blockRef = useCallback(
    (key: string): RefCallback<HTMLDivElement> => {
      let callback = refCallbacks.current.get(key);
      if (!callback) {
        callback = (element) => {
          if (element) blockEls.current.set(key, element);
          else blockEls.current.delete(key);
        };
        refCallbacks.current.set(key, callback);
      }
      return callback;
    },
    [blockEls],
  );
  useEffect(() => {
    pruneToKeys(refCallbacks.current, keyIndex);
  }, [keyIndex]);
  return blockRef;
}

/**
 * Рост строк окна ленты (картинки, превью, шрифт, ширина колонки): блоки окна
 * стоят под ResizeObserver — уведомление приходит после раскладки, до
 * отрисовки кадра, и хозяин успевает удержать якорь и переставить окно в том
 * же кадре. Подписка — только на блоки текущего окна; окно переставилось —
 * подписка переезжает на новые блоки.
 */
export function useFeedResizeObserver({
  keys,
  range,
  blockEls,
  onResize,
}: {
  keys: readonly string[];
  range: FeedWindowRange;
  blockEls: RefObject<BlockEls>;
  /** Проход геометрии хозяина (удержать якорь, переставить окно). */
  onResize: () => void;
}): void {
  const observed = useRef(new Map<string, HTMLElement>());
  const resizeObserver = useRef<ResizeObserver | null>(null);
  // Колбэк — по рефу: наблюдатель живёт одну жизнь, а зовёт последнюю версию.
  const callback = useRef(onResize);
  callback.current = onResize;
  useLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const observedMap = observed.current;
    const observer = new ResizeObserver(() => callback.current());
    resizeObserver.current = observer;
    return () => {
      observer.disconnect();
      // В StrictMode эффект монтируется повторно с новым ResizeObserver —
      // без очистки карты следующий проход счёл бы стартовые блоки подписанными.
      observedMap.clear();
      resizeObserver.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    const observer = resizeObserver.current;
    if (!observer) return;
    const mounted = new Set<string>();
    for (let i = range.start; i < range.end; i++) {
      const key = keys[i] ?? '';
      const el = blockEls.current.get(key);
      if (!el) continue;
      mounted.add(key);
      // При смене `series.key` React может перемонтировать DOM-узел под тем же
      // `block.key` — сверяем ссылку на сам элемент, а не только наличие ключа.
      const prev = observed.current.get(key);
      if (prev !== el) {
        if (prev) observer.unobserve(prev);
        observer.observe(el);
        observed.current.set(key, el);
      }
    }
    for (const [key, el] of observed.current) {
      if (mounted.has(key)) continue;
      observer.unobserve(el);
      observed.current.delete(key);
    }
  });
}

/**
 * Подписка прокрутки окна ленты: на каждое событие переснимает якорь (`settle`)
 * и раз в кадр дотягивает окно (`afterScroll`). Пока идёт плавный перелёт
 * (`isScrollAnimating`), окно не перестраивается — по завершении хост сам зовёт `afterScroll`.
 */
export function useFeedScrollObserver({
  viewportRef,
  settle,
  afterScroll,
}: {
  viewportRef: RefObject<HTMLElement | null>;
  settle: () => void;
  afterScroll: () => void;
}): void {
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    let frame = 0;
    const onScroll = (): void => {
      if (isScrollAnimating(viewport)) return;
      settle();
      if (frame !== 0) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (isScrollAnimating(viewport)) return;
        afterScroll();
      });
    };
    viewport.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      viewport.removeEventListener('scroll', onScroll);
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, [afterScroll, settle, viewportRef]);
}

/**
 * Дожимает прилипание к низу после штатного окончания анимации подъёма нового сообщения
 * и уступает позицию при прерывании жестом читателя (`completed: false`, #1844).
 */
export function useFeedAppendEndObserver(
  viewportRef: RefObject<HTMLElement | null>,
  onAppendEnd: (completed: boolean) => void,
): void {
  const cbRef = useRef(onAppendEnd);
  cbRef.current = onAppendEnd;
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    return subscribeFeedAppendEnd(viewport, (completed) => cbRef.current(completed));
  }, [viewportRef]);
}

/**
 * Сохранение и восстановление точной позиции скролла ленты при скрытии/возврате
 * вкладки через React `<Activity>` (Р7 #1992).
 * Cleanup выполняется ДО `display: none`, а setup при возврате — ДО `ResizeObserver` и `onScroll`.
 */
export function useActivityFeedScroll({
  viewportRef,
  pinnedAtBottom,
  settle,
}: {
  viewportRef: RefObject<HTMLElement | null>;
  pinnedAtBottom: RefObject<boolean>;
  settle: () => void;
}): void {
  const savedScrollRef = useRef<{ scrollTop: number; atBottom: boolean } | null>(null);
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const saved = savedScrollRef.current;
    if (saved && viewport && viewport.clientHeight > 0) {
      savedScrollRef.current = null;
      viewport.scrollTop = saved.atBottom
        ? Math.max(0, viewport.scrollHeight - viewport.clientHeight)
        : saved.scrollTop;
      pinnedAtBottom.current = saved.atBottom;
      settle();
    }
    return () => {
      if (viewport && viewport.clientHeight > 0) {
        savedScrollRef.current = {
          scrollTop: viewport.scrollTop,
          atBottom: pinnedAtBottom.current,
        };
      }
    };
  }, [pinnedAtBottom, settle, viewportRef]);
}

/**
 * Синхронизация геометрии окна после коммита React, до отрисовки кадра:
 * пропускает холостые ререндеры хоста (ховер, печать, счётчики), срабатывает
 * только при смене блоков/окна или ожидании `pendingReveal`.
 */
export function useFeedCommitSync<TBlock>({
  blocks,
  range,
  viewportRef,
  pendingReveal,
  rowIn,
  sameRange,
  sync,
  settle,
}: {
  blocks: readonly TBlock[];
  range: FeedWindowRange;
  viewportRef: RefObject<HTMLElement | null>;
  pendingReveal: RefObject<{
    messageId: string | null;
    onReady: (row: HTMLElement | null) => void;
  } | null>;
  rowIn: (viewport: HTMLElement, messageId: string) => HTMLElement | null;
  sameRange: (a: FeedWindowRange, b: FeedWindowRange) => boolean;
  sync: (skipShift?: boolean) => void;
  settle: () => void;
}): void {
  const syncedRef = useRef<{ blocks: readonly TBlock[]; range: FeedWindowRange } | null>(null);
  useLayoutEffect(() => {
    const prev = syncedRef.current;
    const unchanged = prev !== null && prev.blocks === blocks && sameRange(prev.range, range);
    if (unchanged && !pendingReveal.current) return;
    syncedRef.current = { blocks, range };
    const pending = pendingReveal.current;
    const viewport = viewportRef.current;
    const row =
      pending && viewport && pending.messageId !== null ? rowIn(viewport, pending.messageId) : null;
    const ready =
      pending !== null && viewport !== null && (pending.messageId === null || row !== null);
    sync(ready);
    if (ready) {
      pendingReveal.current = null;
      pending.onReady(row);
      settle();
    }
  });
}
