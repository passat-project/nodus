import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

/** Поля, у которых число строк общее на всё дерево (кроме объединённого head). */
type NaturalFieldKey = 'name' | 'head-name' | 'position' | 'deputy';

const NATURAL_FIELD_KEYS: readonly NaturalFieldKey[] = ['name', 'head-name', 'position', 'deputy'];

/** Запасной габарит до первого замера (и для standalone-тестов). */
const FALLBACK_CARD_HEIGHT = 269;

/** Одна строка имени/должности до применения `--ui-scale` — резерв для jsdom,
 *  где computed line-height может быть `normal`. В браузере берём реальный. */
const NAME_LINE_FALLBACK = 22;
const POSITION_LINE_FALLBACK = 20;

interface LayoutBase {
  forceNameTwo: boolean;
  forcePositionTwo: boolean;
  titleMin: number;
  deputyMin: number;
}

type LayoutState =
  | { phase: 'natural' }
  | ({ phase: 'forced' } & LayoutBase)
  | ({ phase: 'head'; headMin: number } & LayoutBase)
  | ({ phase: 'final'; headMin: number; cardHeight: number } & LayoutBase);

export interface StructureCardLayout {
  cardHeight: number | null;
  cssVars: Record<string, string>;
  /** Общий режим двухстрочных ФИО (включая fallback). */
  forceNameTwo: boolean;
  /** Общий режим двухстрочных должностей. */
  forcePositionTwo: boolean;
}

function measuredLineCount(element: HTMLElement, fallbackLineHeight: number): number {
  const height = element.clientHeight;
  if (height <= 0) return 0;
  const parsed = Number.parseFloat(getComputedStyle(element).lineHeight);
  const lineHeight = Number.isFinite(parsed) && parsed > 0 ? parsed : fallbackLineHeight;
  return Math.round(height / lineHeight);
}

function collectNaturalHeights(root: HTMLDivElement): Record<NaturalFieldKey, number> {
  const heights: Record<NaturalFieldKey, number> = {
    name: 0,
    'head-name': 0,
    position: 0,
    deputy: 0,
  };
  for (const element of root.querySelectorAll<HTMLElement>('[data-structure-field]')) {
    const key = element.dataset.structureField as NaturalFieldKey | undefined;
    if (!key || !NATURAL_FIELD_KEYS.includes(key)) continue;
    if (!element.textContent?.trim()) continue;
    heights[key] = Math.max(heights[key], element.clientHeight);
  }
  return heights;
}

function hasTwoLines(
  root: HTMLDivElement,
  key: 'head-name' | 'position',
  fallbackLineHeight: number,
): boolean {
  for (const element of root.querySelectorAll<HTMLElement>(`[data-structure-field="${key}"]`)) {
    if (!element.textContent?.trim()) continue;
    if (measuredLineCount(element, fallbackLineHeight) > 1) return true;
  }
  return false;
}

/**
 * Глобальная сетка карточек структуры (#1287).
 *
 * Владелец: ФИО и должность — ОДИН блок без межполевых зазоров; блок
 * центрируется напротив аватара. Если хотя бы одно ФИО (или должность)
 * естественно требует двух строк, весь блок переходит в двухстрочный режим:
 * все ФИО (включая fallback) и все должности делятся на две строки, а карточки
 * без должности/руководителя центрируются внутри общей зоны.
 *
 * Замер в layout-эффекте до отрисовки, тремя фазами: natural (естественные
 * строки и флаги) → forced (высота общего блока ФИО+должность) → head
 * (высота самой заполненной карточки). Высота — `offsetHeight`, не
 * масштабированный `getBoundingClientRect` (зум, #1287).
 */
export function useStructureCardLayout(
  rootRef: RefObject<HTMLDivElement | null>,
  deps: {
    roots: unknown;
    statsById: unknown;
    expandedIds: unknown;
  },
): StructureCardLayout {
  const [layout, setLayout] = useState<LayoutState>({ phase: 'natural' });
  const { roots, statsById, expandedIds } = deps;
  const previousDeps = useRef<{
    roots: unknown;
    statsById: unknown;
    expandedIds: unknown;
  } | null>(null);

  // Шрифт мог догрузиться после первого замера — пересчитываем строки.
  useEffect(() => {
    if (typeof document === 'undefined' || !document.fonts) return;
    let cancelled = false;
    void document.fonts.ready.then(() => {
      if (!cancelled) setLayout({ phase: 'natural' });
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    const depsChanged =
      previousDeps.current?.roots !== roots ||
      previousDeps.current?.statsById !== statsById ||
      previousDeps.current?.expandedIds !== expandedIds;

    if (depsChanged) {
      previousDeps.current = { roots, statsById, expandedIds };
      if (layout.phase !== 'natural') {
        setLayout({ phase: 'natural' });
        return;
      }
    }

    if (layout.phase === 'natural') {
      const heights = collectNaturalHeights(root);
      setLayout({
        phase: 'forced',
        forceNameTwo: hasTwoLines(root, 'head-name', NAME_LINE_FALLBACK),
        forcePositionTwo: hasTwoLines(root, 'position', POSITION_LINE_FALLBACK),
        titleMin: heights.name,
        deputyMin: heights.deputy,
      });
      return;
    }

    if (layout.phase === 'forced') {
      const headHeights = Array.from(
        root.querySelectorAll<HTMLElement>('[data-structure-field="head"]'),
      )
        .filter((element) => element.textContent?.trim())
        .map((element) => element.clientHeight);
      const headMin = Math.max(0, ...headHeights);
      setLayout({ ...layout, phase: 'head', headMin });
      return;
    }

    if (layout.phase === 'head') {
      const heights = Array.from(root.querySelectorAll<HTMLElement>('[data-tree-node]')).map(
        (card) => card.offsetHeight,
      );
      const maxHeight = Math.max(0, ...heights);
      setLayout({
        ...layout,
        phase: 'final',
        cardHeight: maxHeight > 0 ? Math.ceil(maxHeight) : FALLBACK_CARD_HEIGHT,
      });
    }
  }, [roots, statsById, expandedIds, layout, rootRef]);

  const titleMin = layout.phase === 'natural' ? 0 : layout.titleMin;
  const deputyMin = layout.phase === 'natural' ? 0 : layout.deputyMin;
  const headMin = layout.phase === 'head' || layout.phase === 'final' ? layout.headMin : 0;
  const cssVars: Record<string, string> = {
    '--structure-name-min-h': `${titleMin}px`,
    '--structure-head-min-h': `${headMin}px`,
    '--structure-deputy-min-h': `${deputyMin}px`,
  };

  return {
    cardHeight: layout.phase === 'final' ? layout.cardHeight : null,
    cssVars,
    forceNameTwo: layout.phase === 'natural' ? false : layout.forceNameTwo,
    forcePositionTwo: layout.phase === 'natural' ? false : layout.forcePositionTwo,
  };
}
