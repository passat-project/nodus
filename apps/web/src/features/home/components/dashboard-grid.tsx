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
 * 12-колоночная сетка полотна на нативном CSS Grid + Pointer Events (#1201,
 * ADR-0058):
 * - в View-режиме — чистый CSS Grid без JS-измерений и «разъезжания» при загрузке;
 * - в Edit-режиме — `user-select: none`, точное перетаскивание за всю шапку виджета
 *   с мгновенным обменом карточек местами (swap по курсору), FLIP-анимацией соседей
 *   (220ms на GPU) и ресайзом за правую/нижнюю грани и уголок.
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

  // Стабильный строковый ключ раскладки для запуска FLIP-анимации при каждом swap/сдвиге.
  const layoutSignature = useMemo(
    () => activeLayout.map((r) => `${r.i}:${r.x},${r.y},${r.w},${r.h}`).join('|'),
    [activeLayout],
  );

  const draggingId = drag?.started ? drag.id : null;

  // FLIP-анимация (First-Last-Invert-Play): когда карточки меняются местами,
  // соседние блоки плавно скользят в свои новые слоты на GPU за 220ms.
  useLayoutEffect(() => {
    const gridEl = gridRef.current;
    if (!gridEl) return;
    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const nodes = gridEl.querySelectorAll<HTMLElement>('[data-grid-item-id]');
    const nextBoxes = new Map<string, { left: number; top: number }>();

    for (const el of nodes) {
      const id = el.dataset.gridItemId;
      if (!id) continue;
      if (id === draggingId) continue;

      const box = el.getBoundingClientRect();
      nextBoxes.set(id, { left: box.left, top: box.top });

      const prev = prevBoxesRef.current.get(id);
      if (isEditing && prev && !reducedMotion && typeof el.animate === 'function') {
        const dx = prev.left - box.left;
        const dy = prev.top - box.top;
        if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
          el.animate(
            [
              { transform: `translate3d(${dx}px, ${dy}px, 0)` },
              { transform: 'translate3d(0, 0, 0)' },
            ],
            { duration: 220, easing: 'cubic-bezier(0.2, 0, 0, 1)' },
          );
        }
      }
    }

    prevBoxesRef.current = nextBoxes;
  }, [draggingId, isEditing, layoutSignature]);

  const activeDragRect = draggingId ? activeLayoutMap.get(draggingId) : null;

  return (
    <div
      ref={gridRef}
      data-dashboard-layout="single"
      className={cn(
        'nodus-dashboard-grid relative grid min-w-0 flex-1 grid-cols-12 gap-4',
        isEditing && 'is-editing select-none p-2',
      )}
      style={{ gridAutoRows: `${ROW_HEIGHT_PX}px` }}
    >
      {/* Пунктирный слот целевой посадки перетаскиваемого виджета */}
      {activeDragRect ? (
        <div
          aria-hidden="true"
          className="pointer-events-none rounded-xl border-2 border-dashed border-primary/50 bg-primary/[0.06] transition-all duration-150"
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
              onDragHandlePointerDown={
                isEditing ? (event) => handleStartDrag(widget.id, event) : undefined
              }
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
