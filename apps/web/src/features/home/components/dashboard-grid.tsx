import 'react-grid-layout/css/styles.css';
import './dashboard-grid.css';

import { useMemo, useRef } from 'react';
import {
  Responsive,
  useContainerWidth,
  verticalCompactor,
  type Layout,
  type LayoutItem,
} from 'react-grid-layout';
import type { DashboardPeriod, DashboardWidget } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { WidgetFrame } from '../widgets/widget-frame.js';

interface DashboardGridProps {
  widgets: readonly DashboardWidget[];
  globalPeriod: DashboardPeriod;
  isEditing: boolean;
  selectedId: string | null;
  onLayoutChange: (
    items: readonly { i: string; x: number; y: number; w: number; h: number }[],
  ) => void;
  onSelect: (id: string) => void;
  onDuplicate: (id: string) => void;
  onRemove: (id: string) => void;
}

/**
 * 12-колоночная адаптивная сетка полотна на `react-grid-layout@2.3.0` (#1201,
 * ADR-0058): владеет только геометрией, не знает о бизнес-данных виджетов.
 * - `useContainerWidth({ debounceTimeout: 100 })` (фикс #2271 дробного DPI);
 * - View-режим полностью блокирует drag и resize;
 * - на экранах от 1280px до ультрашироких работает 12-колоночный брейкпоинт.
 */
export function DashboardGrid({
  widgets,
  globalPeriod,
  isEditing,
  selectedId,
  onLayoutChange,
  onSelect,
  onDuplicate,
  onRemove,
}: DashboardGridProps) {
  const { width, containerRef, mounted } = useContainerWidth({
    initialWidth: 1120,
    debounceTimeout: 16,
  });
  const activeColsRef = useRef(12);

  const lgLayout: LayoutItem[] = useMemo(
    () =>
      widgets.map((w) => ({
        i: w.id,
        x: w.layout.x,
        y: w.layout.y,
        w: w.layout.w,
        h: w.layout.h,
        minW: 2,
        minH: 2,
        maxW: 12,
        maxH: 20,
      })),
    [widgets],
  );

  // Все рабочие ширины от 520px (в т.ч. 1280px/1440px при открытом 340px инспекторе)
  // сохраняют 12-колоночную сетку, чтобы не сжимать и не портить 12-колоночный документ.
  const layouts = useMemo(() => ({ lg: lgLayout }), [lgLayout]);

  const handleCommit = (nextLayout: Layout) => {
    if (!isEditing || activeColsRef.current !== 12) return;
    onLayoutChange(
      nextLayout.map((item) => ({
        i: item.i,
        x: item.x,
        y: item.y,
        w: item.w,
        h: item.h,
      })),
    );
  };

  return (
    <div
      ref={containerRef}
      className={cn(
        'nodus-dashboard-grid min-w-0 flex-1 overflow-hidden',
        isEditing && 'is-editing p-2',
      )}
    >
      {mounted ? (
        <Responsive
          width={width}
          layouts={layouts}
          breakpoints={{ lg: 520, sm: 0 }}
          cols={{ lg: 12, sm: 6 }}
          onBreakpointChange={(_bp, cols) => {
            activeColsRef.current = cols;
          }}
          rowHeight={42}
          margin={[16, 16]}
          containerPadding={[0, 0]}
          dragConfig={{
            enabled: isEditing,
            handle: '.dashboard-drag-handle',
            bounded: true,
            threshold: 4,
          }}
          resizeConfig={{
            enabled: isEditing,
            handles: ['se', 'e', 's'],
          }}
          compactor={verticalCompactor}
          onDragStop={(layout) => handleCommit(layout)}
          onResizeStop={(layout) => handleCommit(layout)}
        >
          {widgets.map((widget) => (
            <div key={widget.id} className="min-w-0">
              <WidgetFrame
                widget={widget}
                globalPeriod={globalPeriod}
                isEditing={isEditing}
                isSelected={selectedId === widget.id}
                onSelect={onSelect}
                onDuplicate={onDuplicate}
                onRemove={onRemove}
              />
            </div>
          ))}
        </Responsive>
      ) : null}
    </div>
  );
}
