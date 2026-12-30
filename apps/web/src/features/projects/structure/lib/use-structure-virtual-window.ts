import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';

/**
 * Порог включения виртуализации списка строк структуры (#2053):
 * небольшие деревья (≤ 80 строк) рендерятся напрямую без спейсеров, а крупные
 * проекты (тысячи задач) держат в DOM только видимое окно + буфер `overscan`.
 */
export const STRUCTURE_VIRTUAL_THRESHOLD = 80;

const DEFAULT_OVERSCAN = 12;
const FALLBACK_VIEWPORT_HEIGHT = 800;

/** Элемент виртуального списка строк с ключом и оценочной высотой в px. */
export interface VirtualWindowItem {
  key: string;
  estimateHeight: number;
}

/** Результат расчёта видимого окна виртуализатора. */
export interface VirtualWindowResult {
  virtualized: boolean;
  startIndex: number;
  endIndex: number;
  topSpacerPx: number;
  bottomSpacerPx: number;
  /** Индексы строк вне видимого окна, которые нужно временно держать в DOM (например, активный DnD). */
  pinnedIndices: number[];
  /** Фабрика стабильных ref-коллбэков по ключу строки для замера переменной высоты (`wrapText`). */
  getRowRef: ((key: string) => (el: HTMLElement | null) => void) | undefined;
}

/** Возвращает текущий размер корневого шрифта (`1rem`) в px для точной оценки высот Tailwind `h-12`/`h-10`. */
export function readRootFontSizePx(): number {
  if (typeof window === 'undefined' || typeof document === 'undefined') return 16;
  const parsed = Number.parseFloat(window.getComputedStyle(document.documentElement).fontSize);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 16;
}

/**
 * Бинарный поиск индекса первой строки, чья нижняя граница строго больше `offset` (`O(log N)`).
 * `offsets` имеет длину `count + 1`, где `offsets[i]` — верхняя координата строки `i`,
 * а `offsets[i + 1]` — её нижняя координата.
 */
export function findFirstIndexEndingAfter(
  offsets: Float64Array,
  count: number,
  offset: number,
): number {
  if (count <= 0) return 0;
  let low = 0;
  let high = count - 1;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if ((offsets[mid + 1] ?? 0) <= offset) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** Вычисляет диапазон `[startIndex, endIndex)` видимых строк с запасом `overscan`. */
export function computeVirtualWindowRange(
  offsets: Float64Array,
  count: number,
  scrollTop: number,
  viewportHeight: number,
  overscan: number,
): { startIndex: number; endIndex: number } {
  if (count <= 0) return { startIndex: 0, endIndex: 0 };
  const safeTop = Math.max(0, scrollTop);
  const safeHeight = viewportHeight > 0 ? viewportHeight : FALLBACK_VIEWPORT_HEIGHT;
  const firstVisible = findFirstIndexEndingAfter(offsets, count, safeTop);
  const lastVisible = findFirstIndexEndingAfter(offsets, count, safeTop + safeHeight);
  return {
    startIndex: Math.max(0, firstVisible - overscan),
    endIndex: Math.min(count, lastVisible + 1 + overscan),
  };
}

/**
 * Лёгкий виртуализатор на спейсерах для дерева вкладки «Структура» (десктоп и мобильный, #2053):
 * - видимые строки живут в обычном потоке документа, поэтому `position: sticky` закреплённых
 *   колонок, горизонтальный скролл `w-max min-w-full`, шапка `DataTableHeader` и линии вставки
 *   DnD работают без позиционирования `absolute`;
 * - `scroll` слушается с `{ passive: true }` и схлопывается через `requestAnimationFrame`;
 * - при `measureVariableHeights` (`wrapText`) единый `ResizeObserver` замеряет фактическую высоту
 *   смонтированных строк и очищается на размонтировании без утечек.
 */
export function useStructureVirtualWindow({
  scrollRef,
  items,
  enabled,
  overscan = DEFAULT_OVERSCAN,
  pinnedKeys,
  measureVariableHeights = false,
}: {
  scrollRef?: RefObject<HTMLElement | null>;
  items: readonly VirtualWindowItem[];
  enabled: boolean;
  overscan?: number;
  pinnedKeys?: ReadonlySet<string>;
  measureVariableHeights?: boolean;
}): VirtualWindowResult {
  const virtualized = enabled && Boolean(scrollRef) && items.length > STRUCTURE_VIRTUAL_THRESHOLD;
  const [scrollState, setScrollState] = useState({ scrollTop: 0, viewportHeight: 0 });
  const [measureVersion, setMeasureVersion] = useState(0);
  const measuredHeightsRef = useRef<Map<string, number>>(new Map());
  const observedNodesRef = useRef<Map<HTMLElement, string>>(new Map());
  const keyToNodeRef = useRef<Map<string, HTMLElement>>(new Map());
  const rowRefCacheRef = useRef<Map<string, (el: HTMLElement | null) => void>>(new Map());
  const rowObserverRef = useRef<ResizeObserver | null>(null);

  // Очищаем кэш замеров при выключении переменного режима или смене набора.
  useEffect(() => {
    if (!measureVariableHeights) {
      measuredHeightsRef.current.clear();
      rowRefCacheRef.current.clear();
    }
  }, [measureVariableHeights]);

  // Единый ResizeObserver для замера высоты строк при переносе текста (`wrapText`).
  useEffect(() => {
    if (!virtualized || !measureVariableHeights || typeof ResizeObserver === 'undefined') {
      rowObserverRef.current?.disconnect();
      rowObserverRef.current = null;
      observedNodesRef.current.clear();
      keyToNodeRef.current.clear();
      return;
    }
    const observer = new ResizeObserver((entries) => {
      let changed = false;
      for (const entry of entries) {
        const el = entry.target as HTMLElement;
        const key = observedNodesRef.current.get(el);
        if (!key) continue;
        // Берём высоту прямо из ResizeObserverEntry без принудительного layout (`getBoundingClientRect`).
        const borderBlockSize = entry.borderBoxSize?.[0]?.blockSize;
        const contentHeight = entry.contentRect?.height;
        const rawHeight =
          borderBlockSize && borderBlockSize > 0
            ? borderBlockSize
            : contentHeight && contentHeight > 0
              ? contentHeight
              : el.getBoundingClientRect().height;
        const nextHeight = Math.round(rawHeight);
        if (nextHeight <= 0) continue;
        const prevHeight = measuredHeightsRef.current.get(key);
        if (prevHeight === undefined || Math.abs(prevHeight - nextHeight) >= 1) {
          measuredHeightsRef.current.set(key, nextHeight);
          changed = true;
        }
      }
      if (changed) setMeasureVersion((v) => v + 1);
    });
    rowObserverRef.current = observer;
    for (const [el] of observedNodesRef.current) observer.observe(el);
    return () => {
      observer.disconnect();
      rowObserverRef.current = null;
    };
  }, [virtualized, measureVariableHeights]);

  const registerRowRef = useCallback((key: string, el: HTMLElement | null) => {
    const prevEl = keyToNodeRef.current.get(key);
    if (prevEl && prevEl !== el) {
      rowObserverRef.current?.unobserve(prevEl);
      observedNodesRef.current.delete(prevEl);
      keyToNodeRef.current.delete(key);
    }
    if (el) {
      keyToNodeRef.current.set(key, el);
      observedNodesRef.current.set(el, key);
      rowObserverRef.current?.observe(el);
    } else {
      rowRefCacheRef.current.delete(key);
    }
  }, []);

  // Кэшированный по ключу ref-коллбэк не пересоздаётся на рендерах и не вызывает thrashing ResizeObserver.
  const getRowRef = useCallback(
    (key: string) => {
      let fn = rowRefCacheRef.current.get(key);
      if (!fn) {
        fn = (el: HTMLElement | null) => registerRowRef(key, el);
        rowRefCacheRef.current.set(key, fn);
      }
      return fn;
    },
    [registerRowRef],
  );

  // Подписка на прокрутку и размер контейнера с rAF-коалесцингом.
  useEffect(() => {
    if (!virtualized || !scrollRef) return;
    const el = scrollRef.current;
    if (!el) return;

    let rafId = 0;
    const sync = () => {
      rafId = 0;
      const nextTop = el.scrollTop;
      const nextHeight = el.clientHeight;
      setScrollState((prev) =>
        prev.scrollTop === nextTop && prev.viewportHeight === nextHeight
          ? prev
          : { scrollTop: nextTop, viewportHeight: nextHeight },
      );
    };
    const schedule = () => {
      if (rafId !== 0) return;
      rafId = window.requestAnimationFrame(sync);
    };

    sync();
    el.addEventListener('scroll', schedule, { passive: true });
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
    ro?.observe(el);
    return () => {
      el.removeEventListener('scroll', schedule);
      ro?.disconnect();
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
    };
  }, [scrollRef, virtualized]);

  const offsets = useMemo(() => {
    const count = items.length;
    const arr = new Float64Array(count + 1);
    if (!virtualized) return arr;
    // `measureVersion` намеренно читается в зависимости для пересчёта после замера `wrapText`.
    void measureVersion;
    const measured = measureVariableHeights ? measuredHeightsRef.current : null;
    let total = 0;
    for (let i = 0; i < count; i += 1) {
      arr[i] = total;
      const item = items[i]!;
      total += measured?.get(item.key) ?? item.estimateHeight;
    }
    arr[count] = total;
    return arr;
  }, [items, measureVariableHeights, measureVersion, virtualized]);

  const range = useMemo(() => {
    if (!virtualized) return { startIndex: 0, endIndex: items.length };
    return computeVirtualWindowRange(
      offsets,
      items.length,
      scrollState.scrollTop,
      scrollState.viewportHeight,
      overscan,
    );
  }, [
    items.length,
    offsets,
    overscan,
    scrollState.scrollTop,
    scrollState.viewportHeight,
    virtualized,
  ]);

  const pinnedIndices = useMemo(() => {
    if (!virtualized || !pinnedKeys || pinnedKeys.size === 0) return [];
    const result: number[] = [];
    for (let i = 0; i < items.length; i += 1) {
      if (i >= range.startIndex && i < range.endIndex) continue;
      if (pinnedKeys.has(items[i]!.key)) result.push(i);
    }
    return result;
  }, [items, pinnedKeys, range.endIndex, range.startIndex, virtualized]);

  if (!virtualized) {
    return {
      virtualized: false,
      startIndex: 0,
      endIndex: items.length,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      pinnedIndices: [],
      getRowRef: undefined,
    };
  }

  const totalHeight = offsets[items.length] ?? 0;
  const topSpacerPx = offsets[range.startIndex] ?? 0;
  const bottomSpacerPx = Math.max(0, totalHeight - (offsets[range.endIndex] ?? totalHeight));

  return {
    virtualized: true,
    startIndex: range.startIndex,
    endIndex: range.endIndex,
    topSpacerPx,
    bottomSpacerPx,
    pinnedIndices,
    getRowRef: measureVariableHeights ? getRowRef : undefined,
  };
}
