import { useCallback, useEffect, useRef, useState } from 'react';

import { placeDraggedItem, snapCellWithHysteresis } from './grid-drag-step.js';
import {
  compactVertical,
  GRID_COLS,
  layoutsEqual,
  resizeItem,
  type GridRect,
} from './grid-layout-engine.js';

/** Базовая высота одной строки сетки и зазор между ячейками (в пикселях). */
export const ROW_HEIGHT_PX = 46;
export const GRID_GAP_PX = 16;
/** Минимальное смещение курсора (в px), после которого клик превращается в перетаскивание. */
const DRAG_THRESHOLD_PX = 4;

export type ResizeAxis = 'e' | 's' | 'se';

/** Состояние активной сессии перетаскивания виджета поверх текущей раскладки сетки. */
export interface DragSession {
  readonly id: string;
  readonly pointerId: number;
  readonly startClientX: number;
  readonly startClientY: number;
  readonly startScrollTop: number;
  readonly scrollParent: HTMLElement | null;
  readonly originRect: GridRect;
  readonly originLayout: readonly GridRect[];
  /** Текущая принятая раскладка сетки: обновляется только при смене целой ячейки. */
  readonly currentLayout: readonly GridRect[];
  /** Последняя принятая целая колонка/строка (Шмитт-триггер против вибрации). */
  readonly lastCellX: number;
  readonly lastCellY: number;
  readonly initialLeft: number;
  readonly initialTop: number;
  readonly initialWidth: number;
  readonly initialHeight: number;
  readonly colStep: number;
  readonly rowStep: number;
  readonly started: boolean;
  readonly dx: number;
  readonly dy: number;
}

/** Состояние активной сессии изменения размеров виджета. */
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

/** Вычисляет шаг одной колонки и одной строки текущей сетки в пикселях (без padding). */
function measureGridSteps(gridEl: HTMLDivElement | null): { colStep: number; rowStep: number } {
  let contentWidth = gridEl?.clientWidth ?? 1200;
  if (gridEl) {
    const style = window.getComputedStyle(gridEl);
    contentWidth -=
      (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0);
  }
  const colWidth = (Math.max(contentWidth, 240) - GRID_GAP_PX * (GRID_COLS - 1)) / GRID_COLS;
  return { colStep: colWidth + GRID_GAP_PX, rowStep: ROW_HEIGHT_PX + GRID_GAP_PX };
}

/**
 * Хук управления Pointer Events для 12-колоночной CSS Grid сетки (#1201, #1466):
 * детерминированное перетаскивание по целым ячейкам (Шмитт-триггер) и ресайз за грани.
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

  /** Старт перетаскивания виджета. */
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
      const itemBox = itemEl.getBoundingClientRect();
      const scrollParent = findScrollParent(gridEl);
      const { colStep, rowStep } = measureGridSteps(gridEl);

      const session: DragSession = {
        id: widgetId,
        pointerId: event.pointerId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startScrollTop: scrollParent?.scrollTop ?? 0,
        scrollParent,
        originRect,
        originLayout: baseLayout,
        currentLayout: baseLayout,
        lastCellX: originRect.x,
        lastCellY: originRect.y,
        initialLeft: itemBox.left - gridBox.left,
        initialTop: itemBox.top - gridBox.top,
        initialWidth: itemBox.width,
        initialHeight: itemBox.height,
        colStep,
        rowStep,
        started: false,
        dx: 0,
        dy: 0,
      };
      dragRef.current = session;
      setDrag(session);
    },
    [baseLayout, gridRef, isEditing],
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

      const { colStep, rowStep } = measureGridSteps(gridRef.current);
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
    [baseLayout, gridRef, isEditing],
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

        const targetX = currentDrag.originRect.x + dx / currentDrag.colStep;
        const targetY = currentDrag.originRect.y + dy / currentDrag.rowStep;
        const maxX = Math.max(0, GRID_COLS - currentDrag.originRect.w);
        const maxBottom = currentDrag.currentLayout.reduce(
          (max, item) => (item.i === currentDrag.id ? max : Math.max(max, item.y + item.h)),
          0,
        );
        const nextCellX = snapCellWithHysteresis(targetX, currentDrag.lastCellX, 0, maxX);
        const nextCellY = snapCellWithHysteresis(targetY, currentDrag.lastCellY, 0, maxBottom);
        const cellChanged =
          nextCellX !== currentDrag.lastCellX || nextCellY !== currentDrag.lastCellY;

        let nextLayout = currentDrag.currentLayout;
        if (cellChanged) {
          nextLayout = placeDraggedItem(
            currentDrag.currentLayout,
            currentDrag.id,
            nextCellX,
            nextCellY,
            Math.sign(nextCellX - currentDrag.lastCellX),
            Math.sign(nextCellY - currentDrag.lastCellY),
            GRID_COLS,
          );
        }

        const nextDrag: DragSession = {
          ...currentDrag,
          started: true,
          dx,
          dy,
          currentLayout: nextLayout,
          lastCellX: nextCellX,
          lastCellY: nextCellY,
        };
        dragRef.current = nextDrag;
        setDrag(nextDrag);

        if (previewRef.current === null || !layoutsEqual(nextLayout, previewRef.current)) {
          previewRef.current = nextLayout;
          setPreviewLayout(nextLayout);
        }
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
        const originLayout = currentDrag.originLayout;
        dragRef.current = null;
        previewRef.current = null;
        setDrag(null);
        setPreviewLayout(null);
        if (wasStarted && committed) {
          const compacted = compactVertical(committed);
          if (!layoutsEqual(compacted, originLayout)) onLayoutChange(compacted);
        }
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
