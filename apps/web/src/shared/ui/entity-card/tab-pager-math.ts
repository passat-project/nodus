import type { RefObject } from 'react';

export const PAGER_OVERLAY_SELECTOR =
  '[data-slot="dialog-content"],[data-slot="sheet-content"],[data-mobile-sheet="true"],[data-slot="popover-content"]';
export const PAGER_BLOCKED_SELECTOR =
  'input, textarea, select, [contenteditable=true], [role=slider], [data-message-id], [data-no-swipe], video, iframe';

/** Минимальное смещение (px) до захвата горизонтальной оси жеста. */
export const AXIS_LOCK_PX = 8;
/** Безопасный отступ от краёв экрана под системный Back-жест (px). */
export const EDGE_GUARD_PX = 20;
/** Окно расчёта скорости флика (ms). */
export const VELOCITY_WINDOW_MS = 100;
/** Порог скорости быстрого флика (px/ms). */
export const FLICK_VELOCITY = 0.32;
/** Доля ширины вьюпорта для фиксации перехода при медленном свайпе. */
export const COMMIT_RATIO = 0.26;
/** Максимальный ход упругого сопротивления на крайней вкладке (px). */
const RUBBER_MAX_PX = 18;
/** Кривая плавной читаемой посадки страниц и индикатора (iOS / Material 3). */
export const PAGER_EASE = 'cubic-bezier(0.32, 0.72, 0, 1)';

export interface PagerDragFrame {
  /** Текущее смещение активной панели (px). */
  dx: number;
  /** Направление: `1` — следующая вкладка справа, `-1` — предыдущая слева. */
  dir: 1 | -1;
  /** Прогресс перехода `0..1`. */
  progress: number;
  /** Ширина сцены (px). */
  width: number;
  /** Достигнут ли край (упругое сопротивление без соседа). */
  edge: boolean;
}

export interface TabPagerGestureOptions {
  viewportRef: RefObject<HTMLDivElement | null>;
  stripRef: RefObject<HTMLDivElement | null>;
  indicatorRef: RefObject<HTMLSpanElement | null>;
  curPaneRef: RefObject<HTMLDivElement | null>;
  curScrimRef: RefObject<HTMLDivElement | null>;
  nextPaneRef: RefObject<HTMLDivElement | null>;
  nextScrimRef: RefObject<HTMLDivElement | null>;
  tabCount: number;
  activeIndex: number;
  onNeighborChange: (neighbor: { index: number; dir: 1 | -1 } | null) => void;
  onCommitIndex: (nextIndex: number) => void;
}

/** Возвращает метрики кнопки вкладки относительно полосы прокрутки. */
export function tabButtonRect(
  strip: HTMLElement | null,
  index: number,
): { left: number; width: number } | null {
  if (!strip || index < 0) return null;
  const tabs = strip.querySelectorAll<HTMLElement>('[role="tab"]');
  const el = tabs[index];
  if (!el) return null;
  return { left: el.offsetLeft, width: el.offsetWidth };
}

/** Применяет позицию и ширину к скользящему индикатору полосы вкладок. */
export function setIndicatorGeometry(
  indicator: HTMLElement | null,
  left: number,
  width: number,
  transition: string,
): void {
  if (!indicator) return;
  indicator.style.transition = transition;
  indicator.style.transform = `translate3d(${left}px, 0, 0)`;
  indicator.style.width = `${width}px`;
  indicator.style.opacity = width > 0 ? '1' : '0';
}

/** Асимптотическое упругое сопротивление на крайней вкладке. */
export function rubberBand(dx: number): number {
  const sign = dx < 0 ? -1 : 1;
  return sign * RUBBER_MAX_PX * (1 - Math.exp(-Math.abs(dx) / 90));
}

/** Проверяет, лежит ли точка касания внутри вложенного горизонтального скроллера. */
export function insideHorizontalScroller(target: Element, root: Element): boolean {
  for (let el: Element | null = target; el && el !== root; el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth + 2 && /auto|scroll/.test(getComputedStyle(el).overflowX)) {
      return true;
    }
  }
  return false;
}

/** Рассчитывает длительность плавной доводки (ms) в комфортном диапазоне [260..340] без мелькания. */
export function computeSettleDuration(
  width: number,
  progress: number,
  commit: boolean,
  vx: number,
  edge: boolean,
): number {
  if (edge) return 260;
  const remaining = commit ? width * (1 - progress) : width * progress;
  const speed = Math.max(Math.abs(vx), 0.75);
  return Math.max(260, Math.min(340, Math.round(remaining / speed)));
}

/** Определяет, должен ли свайп зафиксировать переход на соседнюю вкладку. */
export function shouldCommitSwipe(params: {
  edge: boolean;
  hasNeighbor: boolean;
  dir: 1 | -1;
  vx: number;
  moved: number;
  progress: number;
}): boolean {
  const { edge, hasNeighbor, dir, vx, moved, progress } = params;
  if (edge || !hasNeighbor) return false;
  const flick = Math.abs(vx) >= FLICK_VELOCITY && moved >= 20 && Math.sign(vx) === -dir;
  return flick || progress >= COMMIT_RATIO;
}
