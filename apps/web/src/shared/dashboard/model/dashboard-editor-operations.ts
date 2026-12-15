import {
  compactVertical,
  GRID_COLS,
  rectsOverlap,
  resizeItem,
  type GridRect,
} from './grid-layout-engine.js';
import {
  SIZE_PRESET_WIDTHS,
  mergeGridLayouts,
  type WidgetSizePreset,
} from './dashboard-editor-templates.js';
import { getDashboardWidgets, type DashboardDocumentV2 } from '@nodus/contracts';

/**
 * Чистые трансформации черновика v2 для `useDashboardEditor` (#1538): вынесены
 * из хука, чтобы файл оставался в лимите строк (I5), — логика не изменилась.
 */
export function resizePresetDraft(
  prev: DashboardDocumentV2,
  id: string,
  preset: WidgetSizePreset,
): DashboardDocumentV2 {
  const targetW = SIZE_PRESET_WIDTHS[preset];
  const widgets = getDashboardWidgets(prev);
  const target = widgets.find((w) => w.id === id);
  if (!target) return prev;
  const nextX = Math.min(target.layout.x, GRID_COLS - targetW);
  const rects: GridRect[] = widgets.map((w) => ({
    i: w.id,
    x: w.id === id ? nextX : w.layout.x,
    y: w.layout.y,
    w: w.layout.w,
    h: w.layout.h,
  }));
  // Без minW/minH — точная семантика переноса из use-dashboard-editor (#1538).
  return mergeGridLayouts(prev, resizeItem(rects, id, targetW, target.layout.h, GRID_COLS));
}

/** Клавиатурная альтернатива перетаскиванию (WCAG 2.5.7): шаг вверх/вниз без наложений. */
export function moveStepDraft(
  prev: DashboardDocumentV2,
  id: string,
  direction: 'up' | 'down',
): DashboardDocumentV2 {
  const widgets = getDashboardWidgets(prev);
  const target = widgets.find((w) => w.id === id);
  if (!target) return prev;
  const nextY = direction === 'up' ? Math.max(0, target.layout.y - 2) : target.layout.y + 2;
  const moved: GridRect = { ...target.layout, i: id, y: nextY };
  const rects: GridRect[] = widgets.map((w) => {
    if (w.id === id) return moved;
    const r: GridRect = { i: w.id, ...w.layout };
    return rectsOverlap(moved, r) ? { ...r, y: moved.y + moved.h } : r;
  });
  return mergeGridLayouts(prev, compactVertical(rects, id, GRID_COLS));
}
