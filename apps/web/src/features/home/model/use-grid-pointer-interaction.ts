import { useCallback, useEffect, useRef, useState } from 'react';

import {
  compactVertical,
  GRID_COLS,
  moveItemWithSwap,
  resizeItem,
  type GridRect,
} from './grid-layout-engine.js';

/** Базовая высота одной строки сетки и зазор между ячейками (в пикселях). */
export const ROW_HEIGHT_PX = 46;
export const GRID_GAP_PX = 16;
/** Минимальное смещение курсора (в px), после которого клик превращается в перетаскивание. */
const DRAG_THRESHOLD_PX = 4;

export type ResizeAxis = 'e' | 's' | 'se';

export interface DragSession {
  readonly id: string;
  readonly pointerId: number;
  readonly startClientX: number;
  readonly startClientY: number;
  readonly startScrollTop: number;
  readonly scrollParent: HTMLElement | null;
  readonly originRect: GridRect;
  readonly originLayout: readonly GridRect[];
  readonly initialLeft: number;
  readonly initialTop: number;
  readonly initialWidth: number;
  readonly initialHeight: number;
  /** Координаты контент-зоны сетки на момент старта drag (для точного расчёта pointerCol/Row). */
  readonly gridContentLeft: number;
  readonly gridContentTop: number;
  readonly colStep: number;
  readonly rowStep: number;
  readonly started: boolean;
  readonly dx: number;
  readonly dy: number;
}

export interface ResizeSession {
  readonly id: string;
  readonly axis: ResizeAxis;
  readonly pointerId: number;
  readonly startClientX: number;
  readonly startClientY: number;
  readonly originRect: GridRect;
  readonly originLayout: readonly GridRect[];
  readonly colStep: number;
  readonly rowStep: number;
}

/** Находит ближайший вертикально скроллируемый предок для компенсации скролла при drag. */
function findScrollParent(el: HTMLElement | null): HTMLElement | null {
  let node = el?.parentElement ?? null;
  while (node) {
    const overflowY = window.getComputedStyle(node).overflowY;
    if (overflowY === 'auto' || overflowY === 'scroll') return node;
    node = node.parentElement;
  }
  return null;
}

/**
 * Хук управления Pointer Events для 12-колоночной CSS Grid сетки (#1201):
 * - точное перетаскивание 1-в-1 под курсором с живым swap-обменом карточек;
 * - ресайз за правую/нижнюю грани и уголок с блокировкой выделения текста.
 */
export function useGridPointerInteraction(
  gridRef: React.RefObject<HTMLDivElement | null>,
  baseLayout: readonly GridRect[],
  isEditing: boolean,
  onLayoutChange: (items: readonly GridRect[]) => void,
  minSizes?: ReadonlyMap<string, { minW: number; minH: number }>,
) {
  const [drag, setDrag] = useState<DragSession | null>(null);
  const [resize, setResize] = useState<ResizeSession | null>(null);
  const [previewLayout, setPreviewLayout] = useState<readonly GridRect[] | null>(null);

  const dragRef = useRef<DragSession | null>(null);
  const resizeRef = useRef<ResizeSession | null>(null);
  const previewRef = useRef<readonly GridRect[] | null>(null);
  const minSizesRef = useRef(minSizes);
  dragRef.current = drag;
  resizeRef.current = resize;
  previewRef.current = previewLayout;
  minSizesRef.current = minSizes;

  const isInteracting = Boolean(drag?.started || resize);
  const hasPointerSession = drag !== null || resize !== null;

  useEffect(() => {
    if (!isInteracting) return;
    document.body.classList.add('nodus-grid-dragging');
    return () => {
      document.body.classList.remove('nodus-grid-dragging');
    };
  }, [isInteracting]);

  useEffect(() => {
    if (!isEditing) {
      setDrag(null);
      setResize(null);
      setPreviewLayout(null);
    }
  }, [isEditing]);

  /** Вычисляет шаг одной колонки и одной строки текущей сетки в пикселях (без padding). */
  const measureSteps = useCallback(() => {
    const gridEl = gridRef.current;
    let contentWidth = gridEl?.clientWidth ?? 1200;
    if (gridEl) {
      const style = window.getComputedStyle(gridEl);
      contentWidth -=
        (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0);
    }
    const colWidth = (Math.max(contentWidth, 240) - GRID_GAP_PX * (GRID_COLS - 1)) / GRID_COLS;
    return {
      colStep: colWidth + GRID_GAP_PX,
      rowStep: ROW_HEIGHT_PX + GRID_GAP_PX,
    };
  }, [gridRef]);

  /** Старт перетаскивания виджета за его шапку. */
  const handleStartDrag = useCallback(
    (widgetId: string, event: React.PointerEvent<HTMLElement>) => {
      if (!isEditing || event.button !== 0) return;
      if ((event.target as HTMLElement).closest('button, a, input, select, textarea')) return;

      const gridEl = gridRef.current;
      const itemEl = event.currentTarget.closest<HTMLElement>('[data-grid-item-id]');
      const originRect = baseLayout.find((r) => r.i === widgetId);
      if (!gridEl || !itemEl || !originRect) return;

      event.preventDefault();
      window.getSelection()?.removeAllRanges();

      const gridBox = gridEl.getBoundingClientRect();
      const gridStyle = window.getComputedStyle(gridEl);
      const padLeft = Number.parseFloat(gridStyle.paddingLeft) || 0;
      const padTop = Number.parseFloat(gridStyle.paddingTop) || 0;
      const itemBox = itemEl.getBoundingClientRect();
      const scrollParent = findScrollParent(gridEl);
      const { colStep, rowStep } = measureSteps();

      const session: DragSession = {
        id: widgetId,
        pointerId: event.pointerId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startScrollTop: scrollParent?.scrollTop ?? 0,
        scrollParent,
        originRect,
        originLayout: baseLayout,
        initialLeft: itemBox.left - gridBox.left,
        initialTop: itemBox.top - gridBox.top,
        initialWidth: itemBox.width,
        initialHeight: itemBox.height,
        gridContentLeft: gridBox.left + padLeft,
        gridContentTop: gridBox.top + padTop,
        colStep,
        rowStep,
        started: false,
        dx: 0,
        dy: 0,
      };
      dragRef.current = session;
      setDrag(session);
    },
    [baseLayout, gridRef, isEditing, measureSteps],
  );

  /** Старт изменения размеров виджета за правую/нижнюю грани или уголок. */
  const handleStartResize = useCallback(
    (widgetId: string, axis: ResizeAxis, event: React.PointerEvent<HTMLElement>) => {
      if (!isEditing || event.button !== 0) return;
      const originRect = baseLayout.find((r) => r.i === widgetId);
      if (!originRect) return;

      event.preventDefault();
      event.stopPropagation();
      window.getSelection()?.removeAllRanges();

      const { colStep, rowStep } = measureSteps();
      const session: ResizeSession = {
        id: widgetId,
        axis,
        pointerId: event.pointerId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        originRect,
        originLayout: baseLayout,
        colStep,
        rowStep,
      };
      resizeRef.current = session;
      setResize(session);
      setPreviewLayout(baseLayout);
    },
    [baseLayout, isEditing, measureSteps],
  );

  useEffect(() => {
    if (!hasPointerSession) return;

    const onPointerMove = (event: PointerEvent) => {
      const currentDrag = dragRef.current;
      if (currentDrag && event.pointerId === currentDrag.pointerId) {
        const scrollDeltaY =
          (currentDrag.scrollParent?.scrollTop ?? 0) - currentDrag.startScrollTop;
        const dx = event.clientX - currentDrag.startClientX;
        const dy = event.clientY - currentDrag.startClientY + scrollDeltaY;
        if (!currentDrag.started && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;

        const nextDrag: DragSession = { ...currentDrag, started: true, dx, dy };
        dragRef.current = nextDrag;
        setDrag(nextDrag);

        const targetX = currentDrag.originRect.x + dx / currentDrag.colStep;
        const targetY = currentDrag.originRect.y + dy / currentDrag.rowStep;
        const pointerCol = (event.clientX - currentDrag.gridContentLeft) / currentDrag.colStep;
        const pointerRow =
          (event.clientY - currentDrag.gridContentTop + scrollDeltaY) / currentDrag.rowStep;
        const nextLayout = moveItemWithSwap(
          currentDrag.originLayout,
          currentDrag.id,
          currentDrag.originRect,
          targetX,
          targetY,
          GRID_COLS,
          pointerCol,
          pointerRow,
        );
        previewRef.current = nextLayout;
        setPreviewLayout(nextLayout);
        return;
      }

      const currentResize = resizeRef.current;
      if (currentResize && event.pointerId === currentResize.pointerId) {
        const dx = event.clientX - currentResize.startClientX;
        const dy = event.clientY - currentResize.startClientY;
        const nextW =
          currentResize.axis === 's'
            ? currentResize.originRect.w
            : currentResize.originRect.w + Math.round(dx / currentResize.colStep);
        const nextH =
          currentResize.axis === 'e'
            ? currentResize.originRect.h
            : currentResize.originRect.h + Math.round(dy / currentResize.rowStep);
        const limits = minSizesRef.current?.get(currentResize.id);
        const nextLayout = resizeItem(
          currentResize.originLayout,
          currentResize.id,
          nextW,
          nextH,
          GRID_COLS,
          limits?.minW,
          limits?.minH,
        );
        previewRef.current = nextLayout;
        setPreviewLayout(nextLayout);
      }
    };

    const finishInteraction = (event: PointerEvent) => {
      const currentDrag = dragRef.current;
      if (currentDrag && event.pointerId === currentDrag.pointerId) {
        const committed = previewRef.current;
        const wasStarted = currentDrag.started;
        dragRef.current = null;
        previewRef.current = null;
        setDrag(null);
        setPreviewLayout(null);
        if (wasStarted && committed) onLayoutChange(compactVertical(committed));
        return;
      }

      const currentResize = resizeRef.current;
      if (currentResize && event.pointerId === currentResize.pointerId) {
        const committed = previewRef.current;
        resizeRef.current = null;
        previewRef.current = null;
        setResize(null);
        setPreviewLayout(null);
        if (committed) onLayoutChange(compactVertical(committed));
      }
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerup', finishInteraction);
    window.addEventListener('pointercancel', finishInteraction);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', finishInteraction);
      window.removeEventListener('pointercancel', finishInteraction);
    };
  }, [hasPointerSession, onLayoutChange]);

  return { drag, resize, previewLayout, handleStartDrag, handleStartResize };
}
