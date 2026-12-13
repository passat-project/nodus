import { uiPx } from '../ui-scale.js';

/**
 * Геометрия общего таймлайна в экранных px (#1097, #470). Высоты — дизайн-px,
 * умноженные на масштаб интерфейса (`uiPx`): полосы позиционируются
 * абсолютно и обязаны совпадать с rem-сеткой остального экрана.
 */

/** Высота одной дорожки строки (пересечения идут дорожками друг под другом). */
export const LANE_HEIGHT = uiPx(18);
/** Высота полосы внутри дорожки. */
export const BAR_HEIGHT = uiPx(16);
/** Поле строки сверху и снизу. */
export const ROW_PADDING = uiPx(1);
/** Шапка шкалы — постоянной высоты во всех масштабах. */
export const HEADER_HEIGHT = uiPx(40);
/** Высота верхней полосы месяцев в двухуровневой шапке. */
export const HEADER_MONTH_HEIGHT = uiPx(20);
/** Высота нижней полосы дней/часов в двухуровневой шапке. */
export const HEADER_DAY_HEIGHT = HEADER_HEIGHT - HEADER_MONTH_HEIGHT;
/** Высота заголовка группы строк (подразделение или тип ресурса). */
export const GROUP_HEIGHT = uiPx(24);

/** Высота строки с `laneCount` дорожками (минимум одна дорожка). */
export function rowHeight(laneCount: number): number {
  return Math.max(1, laneCount) * LANE_HEIGHT + ROW_PADDING * 2;
}

/** Верх полосы на дорожке `lane` относительно строки. */
export function barTop(lane: number): number {
  return ROW_PADDING + lane * LANE_HEIGHT + (LANE_HEIGHT - BAR_HEIGHT) / 2;
}

/** Высота двухстрочной дорожки на диаграмме Ганта ресурсов (#470). */
export const RESOURCE_LANE_HEIGHT = uiPx(42);
/** Высота двухстрочной полосы бронирования ресурса (название + сотрудник / дата и время). */
export const RESOURCE_BAR_HEIGHT = uiPx(36);
/** Поле строки ресурса сверху и снизу. */
export const RESOURCE_ROW_PADDING = uiPx(3);

/** Высота строки ресурса с `laneCount` двухстрочными дорожками (1 дорожка = 48px). */
export function resourceRowHeight(laneCount: number): number {
  return Math.max(1, laneCount) * RESOURCE_LANE_HEIGHT + RESOURCE_ROW_PADDING * 2;
}

/** Верх двухстрочной полосы бронирования на дорожке `lane`. */
export function resourceBarTop(lane: number): number {
  return (
    RESOURCE_ROW_PADDING +
    lane * RESOURCE_LANE_HEIGHT +
    (RESOURCE_LANE_HEIGHT - RESOURCE_BAR_HEIGHT) / 2
  );
}

/** Допустимые ширины липкой левой колонки (литералы для сборки Tailwind). */
export type TimelineColumnWidth = 'w-56' | 'w-64';

/** Соответствие ширины левой колонки и левого смещения фонового слоя шкалы. */
const COLUMN_TRACK_OFFSETS: Record<TimelineColumnWidth, string> = {
  'w-56': 'left-56',
  'w-64': 'left-64',
};

/** Возвращает классы ширины левой колонки и смещения фона шкалы. */
export function timelineColumnClasses(columnWidthClass: TimelineColumnWidth = 'w-56'): {
  columnClass: TimelineColumnWidth;
  trackOffsetClass: string;
} {
  return {
    columnClass: columnWidthClass,
    trackOffsetClass: COLUMN_TRACK_OFFSETS[columnWidthClass],
  };
}

/** Ширина колонки сотрудников и смещение трека по умолчанию (`absences`). */
export const EMPLOYEE_COLUMN_CLASS: TimelineColumnWidth = 'w-56';
/** Левый край области шкалы для колонки `w-56`. */
export const TRACK_OFFSET_CLASS = 'left-56';
/** Широкая левая колонка для каталога ресурсов (`w-64`). */
export const RESOURCE_COLUMN_CLASS: TimelineColumnWidth = 'w-64';
/** Левый край области шкалы для колонки `w-64`. */
export const RESOURCE_TRACK_OFFSET_CLASS = 'left-64';
/** Наименьшая ширина сетки: уже — график скроллится по горизонтали. */
export const GRID_MIN_WIDTH_CLASS = 'min-w-[54rem]';
/** Липкая ячейка левой колонки: непрозрачная подложка поверх полос (`z-10`). */
export const STICKY_CELL_CLASS = 'sticky left-0 z-20 bg-card';
