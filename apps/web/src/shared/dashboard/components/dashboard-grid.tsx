import './dashboard-grid.css';

import { useLayoutEffect, useMemo, useRef } from 'react';
import { ui, type DashboardPeriod, type DashboardWidget } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import type { ActiveCrossFilter } from '../model/cross-filter.js';
import { getWidgetMinSize, type GridRect } from '../model/grid-layout-engine.js';
import { ROW_HEIGHT_PX, useGridPointerInteraction } from '../model/use-grid-pointer-interaction.js';
import { WidgetFrame } from '../widgets/widget-frame.js';

interface DashboardGridProps {
  widgets: readonly DashboardWidget[];
  globalPeriod: DashboardPeriod;
  isEditing: boolean;
  selectedId: string | null;
  crossFilters?: readonly ActiveCrossFilter[];
  onToggleCrossFilter?: (next: ActiveCrossFilter, multiSelect: boolean) => void;
  onLayoutChange: (
    items: readonly { i: string; x: number; y: number; w: number; h: number }[],
  ) => void;
  onSelect: (id: string) => void;
  onDuplicate: (id: string) => void;
  onRemove: (id: string) => void;
}

/**
 * 12-колоночная сетка полотна на нативном CSS Grid + Pointer Events (#1201, #1466):
 * - в View-режиме — чистый CSS Grid без JS-измерений;
 * - в Edit-режиме — drag с мгновенным swap и FLIP-анимацией, ресайз за грани и уголок.
 */
export function DashboardGrid({
  widgets,
  globalPeriod,
  isEditing,
  selectedId,
  crossFilters = [],
  onToggleCrossFilter,
  onLayoutChange,
  onSelect,
  onDuplicate,
  onRemove,
}: DashboardGridProps) {
  const gridRef = useRef<HTMLDivElement | null>(null);
  const prevBoxesRef = useRef<Map<string, { left: number; top: number }>>(new Map());
  const prevSignatureRef = useRef<string>('');

  const baseLayout: GridRect[] = useMemo(
    () =>
      widgets.map((w) => ({
        i: w.id,
        x: w.layout.x,
        y: w.layout.y,
        w: w.layout.w,
        h: w.layout.h,
      })),
    [widgets],
  );

  const minSizes = useMemo(
    () => new Map(widgets.map((w) => [w.id, getWidgetMinSize(w.kind)])),
    [widgets],
  );

  const { drag, resize, previewLayout, handleStartDrag, handleStartResize } =
    useGridPointerInteraction(gridRef, baseLayout, isEditing, onLayoutChange, minSizes);

  const activeLayout = previewLayout ?? baseLayout;
  const activeLayoutMap = useMemo(
    () => new Map(activeLayout.map((rect) => [rect.i, rect])),
    [activeLayout],
  );

  const layoutSignature = useMemo(
    () => activeLayout.map((r) => `${r.i}:${r.x},${r.y},${r.w},${r.h}`).join('|'),
    [activeLayout],
  );

  const draggingId = drag?.started ? drag.id : null;

  useLayoutEffect(() => {
    const gridEl = gridRef.current;
    if (!gridEl) return;
    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const layoutChanged =
      prevSignatureRef.current !== '' && prevSignatureRef.current !== layoutSignature;
    prevSignatureRef.current = layoutSignature;

    const nodes = Array.from(gridEl.querySelectorAll<HTMLElement>('[data-grid-item-id]')).filter(
      (el) => Boolean(el.dataset.gridItemId) && el.dataset.gridItemId !== draggingId,
    );

    // Фаза 1 (write): отменяем незавершённые анимации до замера, исключая read-write thrashing.
    for (const el of nodes) {
      if (typeof el.getAnimations === 'function') {
        for (const anim of el.getAnimations()) anim.cancel();
      }
    }

    // Фаза 2 (read): один проход замеров относительно контейнера сетки (без прыжков после скролла).
    const gridBox = gridEl.getBoundingClientRect();
    const nextBoxes = new Map<string, { left: number; top: number }>();
    const toAnimate: { el: HTMLElement; dx: number; dy: number }[] = [];

    for (const el of nodes) {
      const id = el.dataset.gridItemId!;
      const box = el.getBoundingClientRect();
      const relLeft = box.left - gridBox.left;
      const relTop = box.top - gridBox.top;
      nextBoxes.set(id, { left: relLeft, top: relTop });

      const prev = prevBoxesRef.current.get(id);
      if (
        isEditing &&
        layoutChanged &&
        prev &&
        !reducedMotion &&
        typeof el.animate === 'function'
      ) {
        const dx = prev.left - relLeft;
        const dy = prev.top - relTop;
        if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
          toAnimate.push({ el, dx, dy });
        }
      }
    }

    // Фаза 3 (write): запускаем WAAPI FLIP-анимации пакетом после всех чтений геометрии.
    for (const { el, dx, dy } of toAnimate) {
      el.animate(
        [{ transform: `translate3d(${dx}px, ${dy}px, 0)` }, { transform: 'translate3d(0, 0, 0)' }],
        { duration: 180, easing: 'cubic-bezier(0.2, 0, 0, 1)' },
      );
    }

    prevBoxesRef.current = nextBoxes;
  }, [draggingId, isEditing, layoutSignature]);

  const activeDragRect = draggingId ? activeLayoutMap.get(draggingId) : null;

  return (
    <div
      ref={gridRef}
      data-dashboard-layout="grid"
      className={cn(
        'nodus-dashboard-grid relative grid min-w-0 flex-1 grid-cols-12 gap-4',
        isEditing && 'is-editing select-none',
      )}
      style={{
        gridAutoRows: `${ROW_HEIGHT_PX}px`,
        minHeight: drag?.started ? `${drag.minGridHeightPx}px` : undefined,
      }}
    >
      {activeDragRect ? (
        <div
          aria-hidden="true"
          className="pointer-events-none rounded-xl border border-dashed border-border/80 bg-muted/35"
          style={{
            gridColumn: `${activeDragRect.x + 1} / span ${activeDragRect.w}`,
            gridRow: `${activeDragRect.y + 1} / span ${activeDragRect.h}`,
          }}
        />
      ) : null}

      {widgets.map((widget) => {
        const rect = activeLayoutMap.get(widget.id) ?? {
          i: widget.id,
          x: widget.layout.x,
          y: widget.layout.y,
          w: widget.layout.w,
          h: widget.layout.h,
        };
        const isDraggingThis = draggingId === widget.id;
        const isResizingThis = resize?.id === widget.id;

        const style: React.CSSProperties = isDraggingThis
          ? {
              position: 'absolute',
              left: `${drag!.initialLeft}px`,
              top: `${drag!.initialTop}px`,
              width: `${drag!.initialWidth}px`,
              height: `${drag!.initialHeight}px`,
              transform: `translate3d(${drag!.dx}px, ${drag!.dy}px, 0) scale(1.01)`,
              zIndex: 30,
              pointerEvents: 'none',
            }
          : {
              gridColumn: `${rect.x + 1} / span ${rect.w}`,
              gridRow: `${rect.y + 1} / span ${rect.h}`,
            };

        return (
          <div
            key={widget.id}
            data-grid-item-id={widget.id}
            className={cn(
              'nodus-grid-item relative min-w-0',
              isDraggingThis && 'rounded-xl shadow-xl ring-2 ring-primary/40',
              isResizingThis && 'z-20 rounded-xl ring-2 ring-primary/50',
            )}
            style={style}
          >
            <WidgetFrame
              widget={widget}
              globalPeriod={globalPeriod}
              isEditing={isEditing}
              isSelected={selectedId === widget.id}
              crossFilters={crossFilters}
              onToggleCrossFilter={onToggleCrossFilter}
              onSelect={onSelect}
              onDuplicate={onDuplicate}
              onRemove={onRemove}
              onDragStart={isEditing ? handleStartDrag : undefined}
            />

            {isResizingThis ? (
              <span className="pointer-events-none absolute right-2 bottom-2 z-30 rounded bg-primary px-1.5 py-0.5 font-mono text-label-xs font-medium text-primary-foreground shadow-sm">
                {rect.w} × {rect.h}
              </span>
            ) : null}

            {isEditing && !isDraggingThis ? (
              <>
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label={ui.home.dashboard.resizeWidth}
                  onPointerDown={(e) => handleStartResize(widget.id, 'e', e)}
                  className="nodus-resize-edge-e"
                />
                <div
                  role="separator"
                  aria-orientation="horizontal"
                  aria-label={ui.home.dashboard.resizeHeight}
                  onPointerDown={(e) => handleStartResize(widget.id, 's', e)}
                  className="nodus-resize-edge-s"
                />
                <div
                  role="separator"
                  aria-label={ui.home.dashboard.resizeCorner}
                  onPointerDown={(e) => handleStartResize(widget.id, 'se', e)}
                  className="nodus-resize-corner-se"
                />
              </>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
