import type { DashboardWidget, DashboardWidthMode } from '@nodus/contracts';

/** Порог ширины контейнера (px), ниже которого сетка складывается в 1 колонку. */
export const DASHBOARD_STACK_MAX_PX = 760;

/**
 * Порог ширины контейнера (px) для ноутбуков и масштаба 125–150%:
 * ниже 1160px плотные ряды из ≥3 узких плиток (`w <= 4`, например 4 KPI)
 * перестраиваются в 2×2 (`w = 6`), чтобы заголовки не обрезались.
 */
export const DASHBOARD_COMPACT_MAX_PX = 1160;

/** Порог ширины контейнера (px), с которого появляется личная кнопка ширины («Стандартная / Во всю ширину»). */
export const DASHBOARD_WIDE_OVERRIDE_MIN_PX = 1800;

/** Режим отображения сетки дашборда (режим «Две колонки» полностью удалён по решению Р4 #1466). */
export type DashboardLayoutMode = 'stack' | 'compact' | 'grid';

/** Неделимая горизонтальная секция (полоса) 12-колоночной сетки. */
export interface DashboardBand {
  readonly minY: number;
  readonly maxY: number;
  readonly height: number;
  readonly widgets: readonly DashboardWidget[];
}

/** Виджет с адаптированными координатами `(x, y, w, h)` в компактном ноутбучном режиме. */
export interface PlacedWidget {
  readonly widget: DashboardWidget;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** Сортирует виджеты в естественном порядке чтения: сверху вниз, слева направо. */
export function sortWidgetsReadingOrder(widgets: readonly DashboardWidget[]): DashboardWidget[] {
  return [...widgets].sort(
    (a, b) => a.layout.y - b.layout.y || a.layout.x - b.layout.x || a.id.localeCompare(b.id),
  );
}

/**
 * Группирует виджеты 12-колоночной сетки в непересекающиеся по вертикали секции (bands),
 * чтобы сохранять авторскую композицию при компактном складывании.
 */
export function groupWidgetsIntoBands(widgets: readonly DashboardWidget[]): DashboardBand[] {
  const sorted = sortWidgetsReadingOrder(widgets);
  const bands: { minY: number; maxY: number; widgets: DashboardWidget[] }[] = [];

  for (const widget of sorted) {
    const start = widget.layout.y;
    const end = widget.layout.y + widget.layout.h;
    const current = bands[bands.length - 1];
    if (current && start < current.maxY) {
      current.widgets.push(widget);
      if (end > current.maxY) current.maxY = end;
    } else {
      bands.push({ minY: start, maxY: end, widgets: [widget] });
    }
  }

  return bands.map((band) => ({
    minY: band.minY,
    maxY: band.maxY,
    height: band.maxY - band.minY,
    widgets: band.widgets,
  }));
}

/**
 * Строит компактную раскладку для ширины `760–1159 px`:
 * плотные ряды (≥3 карточки шириной `w <= 4`, например 4 KPI) раскладываются
 * по 2 в ряд (`w = 6`), графики `8+4` и пары `6+6` сохраняют пропорции.
 */
export function buildCompactWidgets(widgets: readonly DashboardWidget[]): PlacedWidget[] {
  const bands = groupWidgetsIntoBands(widgets);
  const placed: PlacedWidget[] = [];
  let cursorY = 0;

  for (const band of bands) {
    const isDenseNarrowBand =
      band.widgets.length >= 3 && band.widgets.every((widget) => widget.layout.w <= 4);

    if (isDenseNarrowBand) {
      for (let idx = 0; idx < band.widgets.length; idx += 2) {
        const left = band.widgets[idx]!;
        const right = band.widgets[idx + 1];
        const rowH = Math.max(left.layout.h, right?.layout.h ?? 0);
        placed.push({
          widget: left,
          x: 0,
          y: cursorY,
          w: right ? 6 : 12,
          h: left.layout.h,
        });
        if (right) {
          placed.push({
            widget: right,
            x: 6,
            y: cursorY,
            w: 6,
            h: right.layout.h,
          });
        }
        cursorY += rowH;
      }
    } else {
      for (const widget of band.widgets) {
        placed.push({
          widget,
          x: widget.layout.x,
          y: cursorY + (widget.layout.y - band.minY),
          w: widget.layout.w,
          h: widget.layout.h,
        });
      }
      cursorY += band.height;
    }
  }

  return placed;
}

/** Определяет активный режим сетки (`stack` / `compact` / `grid`) по ширине контейнера и режиму правки. */
export function resolveDashboardLayoutMode(params: {
  containerWidth: number;
  isEditing: boolean;
}): DashboardLayoutMode {
  const { containerWidth, isEditing } = params;
  if (isEditing || containerWidth <= 0) return 'grid';
  if (containerWidth < DASHBOARD_STACK_MAX_PX) return 'stack';
  if (containerWidth < DASHBOARD_COMPACT_MAX_PX) return 'compact';
  return 'grid';
}

/**
 * Вычисляет итоговый режим ширины полотна:
 * в Edit всегда действует авторская настройка `authorMode`; в View на широких экранах
 * (`>= 1800px`) пользователь может локально переключить ширину через `personalOverride`.
 */
export function resolveEffectiveWidthMode(params: {
  authorMode: DashboardWidthMode;
  personalOverride: DashboardWidthMode | null;
  containerWidth: number;
  isEditing: boolean;
}): DashboardWidthMode {
  const { authorMode, personalOverride, containerWidth, isEditing } = params;
  if (isEditing || containerWidth < DASHBOARD_WIDE_OVERRIDE_MIN_PX) return authorMode;
  return personalOverride ?? authorMode;
}

/** Возвращает CSS-класс максимальной ширины контейнера полотна (Р4 #1466). */
export function resolveDashboardContainerMaxWidth(
  widthMode: DashboardWidthMode,
  inspectorOpen: boolean,
): string {
  if (widthMode === 'full') return 'max-w-none';
  return inspectorOpen ? 'max-w-[2020px]' : 'max-w-[1640px]';
}
