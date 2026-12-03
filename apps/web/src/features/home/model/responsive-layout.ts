import type { DashboardWidget } from '@nodus/contracts';

/** Порог ширины контейнера (px), ниже которого сетка складывается в 1 колонку. */
export const DASHBOARD_STACK_MAX_PX = 760;

/**
 * Порог ширины контейнера (px) для ноутбуков и экранов с масштабом 125–150%
 * (1366/1440px, 1920@150%): ниже 1160px ряды из ≥3 узких плиток (`w <= 4`, например
 * 4 KPI) автоматически перестраиваются в 2×2 (`w = 6`), чтобы заголовки не резались.
 */
export const DASHBOARD_COMPACT_MAX_PX = 1160;

/**
 * Порог ширины контейнера (px), начиная с которого включается двухпоточная
 * компоновка («Command Center»: два 12-колоночных крыла рядом) для 2K/Ultrawide.
 * При 2000px каждое крыло получает ~980px — комфортный диапазон 12-колоночной сетки.
 */
export const DASHBOARD_DUAL_MIN_PX = 2000;

/** Минимальная суммарная высота сетки в строках, при которой есть смысл делить на 2 крыла. */
const DUAL_MIN_TOTAL_ROWS = 12;

/** Режим отображения дашборда в зависимости от ширины рабочей зоны и выбора пользователя. */
export type DashboardLayoutMode = 'stack' | 'compact' | 'single' | 'dual';

/** Личное предпочтение отображения на широких экранах (`localStorage`). */
export type WideLayoutPreference = 'dual' | 'single';

/** Неделимая горизонтальная секция (полоса) 12-колоночной сетки. */
export interface DashboardBand {
  readonly minY: number;
  readonly maxY: number;
  readonly height: number;
  readonly widgets: readonly DashboardWidget[];
}

/** Виджет с нормализованными координатами `y` и `h` внутри своего крыла. */
export interface WingWidget {
  readonly widget: DashboardWidget;
  readonly y: number;
  readonly h: number;
}

/** Результат разбиения 12-колоночного дашборда на два сбалансированных крыла. */
export interface DualWingLayout {
  readonly left: readonly WingWidget[];
  readonly right: readonly WingWidget[];
  readonly leftRows: number;
  readonly rightRows: number;
}

/** Сортирует виджеты в естественном порядке чтения: сверху вниз, слева направо. */
export function sortWidgetsReadingOrder(widgets: readonly DashboardWidget[]): DashboardWidget[] {
  return [...widgets].sort(
    (a, b) => a.layout.y - b.layout.y || a.layout.x - b.layout.x || a.id.localeCompare(b.id),
  );
}

/**
 * Группирует виджеты 12-колоночной сетки в непересекающиеся по вертикали секции (bands).
 * Если два виджета перекрываются по Y (например, высокий блок слева и два блока справа),
 * они попадают в одну неделимую секцию, чтобы сохранять авторскую композицию.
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

/** Нормализует координаты `y` списка секций так, чтобы крыло начиналось строго с `y = 0`. */
function normalizeWing(bands: readonly DashboardBand[]): {
  items: WingWidget[];
  rows: number;
} {
  let cursorY = 0;
  const items: WingWidget[] = [];
  for (const band of bands) {
    for (const widget of band.widgets) {
      items.push({
        widget,
        y: cursorY + (widget.layout.y - band.minY),
        h: widget.layout.h,
      });
    }
    cursorY += band.height;
  }
  return { items, rows: cursorY };
}

/** Максимальная разница высот (в строках), при которой нижний ряд короткого крыла дотягивается до ровной кромки. */
const MAX_WING_BALANCE_DELTA = 4;

/**
 * Если разница высот крыльев небольшая (1..4 строки) и нижнюю кромку короткого
 * крыла образуют не-KPI виджеты (графики, рейтинги, списки), аккуратно дотягивает
 * их высоту до уровня соседнего крыла — обе половины образуют ровный прямоугольник.
 */
function balanceWingBottom(
  wing: { items: WingWidget[]; rows: number },
  targetRows: number,
): { items: WingWidget[]; rows: number } {
  const diff = targetRows - wing.rows;
  if (diff <= 0 || diff > MAX_WING_BALANCE_DELTA) return wing;

  const bottomItems = wing.items.filter((item) => item.y + item.h === wing.rows);
  if (bottomItems.length === 0 || bottomItems.some((item) => item.widget.kind === 'kpi')) {
    return wing;
  }
  const bottomIds = new Set(bottomItems.map((item) => item.widget.id));
  return {
    rows: targetRows,
    items: wing.items.map((item) =>
      bottomIds.has(item.widget.id) ? { ...item, h: item.h + diff } : item,
    ),
  };
}

/**
 * Делит 12-колоночный документ компании на два сбалансированных по высоте
 * 12-колоночных крыла с сохранением порядка чтения (верхние секции — слева,
 * нижние — справа). Возвращает `null`, если виджетов слишком мало для двух крыльев.
 */
export function splitWidgetsIntoDualColumns(
  widgets: readonly DashboardWidget[],
): DualWingLayout | null {
  const bands = groupWidgetsIntoBands(widgets);
  if (bands.length < 2) return null;

  const totalHeight = bands.reduce((sum, band) => sum + band.height, 0);
  if (totalHeight < DUAL_MIN_TOTAL_ROWS) return null;

  let bestSplit = 1;
  let bestMax = Number.POSITIVE_INFINITY;
  let bestDiff = Number.POSITIVE_INFINITY;
  let leftSum = 0;

  for (let i = 1; i < bands.length; i += 1) {
    leftSum += bands[i - 1]!.height;
    const rightSum = totalHeight - leftSum;
    const maxHeight = Math.max(leftSum, rightSum);
    const diff = Math.abs(leftSum - rightSum);

    if (maxHeight < bestMax || (maxHeight === bestMax && diff < bestDiff)) {
      bestMax = maxHeight;
      bestDiff = diff;
      bestSplit = i;
    }
  }

  const rawLeft = normalizeWing(bands.slice(0, bestSplit));
  const rawRight = normalizeWing(bands.slice(bestSplit));
  const targetRows = Math.max(rawLeft.rows, rawRight.rows);
  const left = balanceWingBottom(rawLeft, targetRows);
  const right = balanceWingBottom(rawRight, targetRows);

  return {
    left: left.items,
    right: right.items,
    leftRows: left.rows,
    rightRows: right.rows,
  };
}

/** Виджет с адаптированными координатами `(x, y, w, h)` в компактном ноутбучном режиме. */
export interface PlacedWidget {
  readonly widget: DashboardWidget;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/**
 * Строит ноутбучную раскладку для рабочей зоны `760–1159 px` (#1201):
 * перегруженные узкие секции (≥3 карточки шириной `w <= 4`, например 4 KPI в ряд)
 * автоматически перестраиваются по 2 в ряд (`w = 6`), чтобы текст не обрезался;
 * графики `8+4` и пары `6+6` сохраняют привычные пропорции.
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

/**
 * Определяет активный режим раскладки дашборда по ширине контейнера,
 * режиму редактирования, числу секций и личному предпочтению пользователя.
 */
export function resolveDashboardLayoutMode(params: {
  containerWidth: number;
  isEditing: boolean;
  canSplitDual: boolean;
  widePreference: WideLayoutPreference;
}): DashboardLayoutMode {
  const { containerWidth, isEditing, canSplitDual, widePreference } = params;
  // В режиме редактирования всегда правим единую 12-колоночную модель компании.
  if (isEditing) return 'single';
  // В jsdom или до первого измерения DOM (width === 0) оставляем базовые 12 колонок.
  if (containerWidth <= 0) return 'single';
  if (containerWidth < DASHBOARD_STACK_MAX_PX) return 'stack';
  if (containerWidth < DASHBOARD_COMPACT_MAX_PX) return 'compact';
  if (containerWidth >= DASHBOARD_DUAL_MIN_PX && canSplitDual && widePreference === 'dual') {
    return 'dual';
  }
  return 'single';
}
