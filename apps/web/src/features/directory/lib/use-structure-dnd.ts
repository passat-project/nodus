import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { DepartmentLayoutItem, DepartmentNode } from '@nodus/contracts';

import { findDepartment } from './department-tree.js';
import { buildReorderItems } from './structure-columns.js';
import {
  resolveCachedDrop,
  sameStructureDrop,
  snapshotDropLayout,
  type CachedDropLayout,
  type StructureDrop,
} from './structure-drop.js';

/** Порог сдвига курсора (экранные px), после которого начинается перетаскивание. */
const DRAG_THRESHOLD_PX = 4;

/** Активное состояние перетаскивания карточки за ручку (#1483).
 *  Координаты мыши при движении НЕ хранятся в React-состоянии — призрак
 *  двигается напрямую через `ghostRef` (`translate3d`), чтобы не перерендеривать
 *  всё дерево и SVG-рёбра на каждый `pointermove`. */
export interface StructureDragState {
  draggedId: string;
  parentId: string;
  mode: 'row' | 'comb';
  nodeName: string;
  initialX: number;
  initialY: number;
  width: number;
  height: number;
  drop: StructureDrop | null;
}

interface PendingDrag {
  pointerId: number;
  handleElement: HTMLButtonElement | null;
  startX: number;
  startY: number;
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
  draggedId: string;
  parentId: string;
  mode: 'row' | 'comb';
  nodeName: string;
  cachedLayout: CachedDropLayout | null;
  active: boolean;
}

/**
 * Контроллер перетаскивания подразделений за ручку на масштабируемом канвасе (#1483).
 * Навешивает `window`-слушатели только на время активного жеста, кэширует `DropRect`
 * соседей (переснимая кэш при панораме/зуме/resize и изменении `roots`), двигает
 * призрак через `ghostRef` (`translate3d`) в `requestAnimationFrame` и защищён от
 * залипания (`setPointerCapture`, `blur`, `lostpointercapture`, `buttons === 0`, `Escape`).
 */
export function useStructureDnd({
  roots,
  nodeRefs,
  view,
  onReorder,
}: {
  roots: DepartmentNode[];
  nodeRefs: React.RefObject<Map<string, HTMLDivElement>>;
  /** Текущий трансформ полотна: при панораме/зуме во время драга кэш `DropRect` обновляется. */
  view?: { x: number; y: number; zoom: number };
  onReorder?: (parentId: string, items: DepartmentLayoutItem[]) => void;
}) {
  const [dragState, setDragState] = useState<StructureDragState | null>(null);
  const ghostRef = useRef<HTMLDivElement | null>(null);
  const pendingRef = useRef<PendingDrag | null>(null);
  const dropRef = useRef<StructureDrop | null>(null);
  const latestPointRef = useRef<{ x: number; y: number } | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const detachRef = useRef<(() => void) | null>(null);
  const rootsRef = useRef(roots);
  const reorderRef = useRef(onReorder);

  useEffect(() => {
    rootsRef.current = roots;
  }, [roots]);

  useEffect(() => {
    reorderRef.current = onReorder;
  }, [onReorder]);

  /** Обновляет кэш `DropRect` и пересчитывает индикатор сброса (при панораме/зуме/resize). */
  const refreshCachedLayout = useCallback(() => {
    const pending = pendingRef.current;
    if (!pending) return;
    pending.cachedLayout = snapshotDropLayout(rootsRef.current, pending.parentId, nodeRefs.current);
    const point = latestPointRef.current;
    if (!pending.active || !point) return;
    const nextDrop = resolveCachedDrop(point, pending.cachedLayout, pending.draggedId);
    if (!sameStructureDrop(dropRef.current, nextDrop)) {
      dropRef.current = nextDrop;
      setDragState((current) => (current ? { ...current, drop: nextDrop } : current));
    }
  }, [nodeRefs]);

  /** При смене панорамы, масштаба или дерева во время драга обновляем кэш координат. */
  useLayoutEffect(() => {
    refreshCachedLayout();
  }, [roots, view?.x, view?.y, view?.zoom, refreshCachedLayout]);

  /** Полностью завершает жест, снимает все слушатели, rAF и pointer capture. */
  const stopDrag = useCallback(() => {
    if (rafIdRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    const pending = pendingRef.current;
    if (pending?.handleElement) {
      try {
        if (pending.handleElement.hasPointerCapture?.(pending.pointerId)) {
          pending.handleElement.releasePointerCapture(pending.pointerId);
        }
      } catch {
        // Синтетические pointerId в jsdom или уже отпущенный захват.
      }
    }
    detachRef.current?.();
    detachRef.current = null;
    pendingRef.current = null;
    dropRef.current = null;
    latestPointRef.current = null;
    setDragState(null);
  }, []);

  /** Гарантированная очистка при размонтировании компонента. */
  useEffect(() => () => stopDrag(), [stopDrag]);

  /** Применяет позицию курсора к `ghostRef` и обновляет `drop` только при смене слота. */
  const applyMovePoint = useCallback((point: { x: number; y: number }, pending: PendingDrag) => {
    if (ghostRef.current) {
      ghostRef.current.style.transform = `translate3d(${point.x - pending.offsetX}px, ${point.y - pending.offsetY}px, 0)`;
    }
    const nextDrop = resolveCachedDrop(point, pending.cachedLayout, pending.draggedId);
    if (!sameStructureDrop(dropRef.current, nextDrop)) {
      dropRef.current = nextDrop;
      setDragState((current) => (current ? { ...current, drop: nextDrop } : current));
    }
  }, []);

  /** Старт перетаскивания по нажатию на ручку `⋮⋮` карточки. */
  const startDrag = useCallback(
    (
      event: React.PointerEvent<HTMLButtonElement>,
      info: { node: DepartmentNode; parentId: string; mode: 'row' | 'comb' },
    ) => {
      if (event.button !== 0 || !reorderRef.current) return;
      event.stopPropagation();
      event.preventDefault();
      if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
        if (
          document.activeElement.tagName === 'INPUT' ||
          document.activeElement.tagName === 'TEXTAREA'
        ) {
          document.activeElement.blur();
        }
      }

      stopDrag();

      const cardElement = nodeRefs.current?.get(info.node.id);
      const rect = cardElement?.getBoundingClientRect();
      const handleElement = event.currentTarget;
      const pending: PendingDrag = {
        pointerId: event.pointerId,
        handleElement,
        startX: event.clientX,
        startY: event.clientY,
        offsetX: rect ? event.clientX - rect.left : 0,
        offsetY: rect ? event.clientY - rect.top : 0,
        width: rect?.width ?? 288,
        height: rect?.height ?? 200,
        draggedId: info.node.id,
        parentId: info.parentId,
        mode: info.mode,
        nodeName: info.node.name,
        cachedLayout: snapshotDropLayout(rootsRef.current, info.parentId, nodeRefs.current),
        active: false,
      };
      pendingRef.current = pending;

      const onPointerMove = (moveEvent: PointerEvent) => {
        const current = pendingRef.current;
        if (!current || current.pointerId !== moveEvent.pointerId) return;
        if (moveEvent.pointerType === 'mouse' && (moveEvent.buttons & 1) === 0) {
          stopDrag();
          return;
        }
        const point = { x: moveEvent.clientX, y: moveEvent.clientY };
        latestPointRef.current = point;
        if (!current.active) {
          const moved = Math.hypot(point.x - current.startX, point.y - current.startY);
          if (moved < DRAG_THRESHOLD_PX) return;
          current.active = true;
          try {
            current.handleElement?.setPointerCapture?.(current.pointerId);
          } catch {
            // Синтетические события в jsdom без активного pointerId.
          }
          const initialDrop = resolveCachedDrop(point, current.cachedLayout, current.draggedId);
          dropRef.current = initialDrop;
          setDragState({
            draggedId: current.draggedId,
            parentId: current.parentId,
            mode: current.mode,
            nodeName: current.nodeName,
            initialX: point.x - current.offsetX,
            initialY: point.y - current.offsetY,
            width: current.width,
            height: current.height,
            drop: initialDrop,
          });
          return;
        }

        if (rafIdRef.current === null) {
          rafIdRef.current = requestAnimationFrame(() => {
            rafIdRef.current = null;
            const activePending = pendingRef.current;
            const latest = latestPointRef.current;
            if (!activePending?.active || !latest) return;
            applyMovePoint(latest, activePending);
          });
        }
      };

      const onPointerUp = (upEvent: PointerEvent) => {
        const current = pendingRef.current;
        if (!current || current.pointerId !== upEvent.pointerId) return;
        const wasActive = current.active;
        const finalDrop = wasActive
          ? resolveCachedDrop(
              { x: upEvent.clientX, y: upEvent.clientY },
              current.cachedLayout,
              current.draggedId,
            )
          : dropRef.current;
        stopDrag();
        if (!wasActive || !finalDrop || !reorderRef.current) return;
        const parent = findDepartment(rootsRef.current, current.parentId);
        if (!parent) return;
        const items = buildReorderItems(parent.children, current.draggedId, finalDrop.move);
        if (items) reorderRef.current(current.parentId, items);
      };

      const onPointerCancel = (cancelEvent: PointerEvent) => {
        if (pendingRef.current?.pointerId === cancelEvent.pointerId) stopDrag();
      };

      const onKeyDown = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key === 'Escape' && pendingRef.current) {
          keyEvent.preventDefault();
          keyEvent.stopPropagation();
          stopDrag();
        }
      };

      const onWindowBlur = () => {
        if (pendingRef.current) stopDrag();
      };

      const onLostPointerCapture = () => {
        if (pendingRef.current?.active) stopDrag();
      };

      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerCancel);
      window.addEventListener('keydown', onKeyDown, true);
      window.addEventListener('blur', onWindowBlur);
      window.addEventListener('resize', refreshCachedLayout);
      handleElement?.addEventListener('lostpointercapture', onLostPointerCapture);

      detachRef.current = () => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerCancel);
        window.removeEventListener('keydown', onKeyDown, true);
        window.removeEventListener('blur', onWindowBlur);
        window.removeEventListener('resize', refreshCachedLayout);
        handleElement?.removeEventListener('lostpointercapture', onLostPointerCapture);
      };
    },
    [applyMovePoint, nodeRefs, refreshCachedLayout, stopDrag],
  );

  return { dragState, ghostRef, startDrag };
}
