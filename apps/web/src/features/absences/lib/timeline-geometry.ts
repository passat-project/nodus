import { uiPx } from '../../../shared/ui/ui-scale.js';

/**
 * Геометрия графика отсутствий в экранных px (#1097). Высоты — дизайн-px,
 * умноженные на масштаб интерфейса (`uiPx`): полосы позиционируются
 * абсолютно и обязаны совпадать с rem-сеткой остального экрана.
 */

/** Высота одной дорожки строки (пересечения идут дорожками друг под другом). */
export const LANE_HEIGHT = uiPx(18);
/** Высота полосы отсутствия внутри дорожки. */
export const BAR_HEIGHT = uiPx(16);
/** Поле строки сверху и снизу. */
export const ROW_PADDING = uiPx(1);
/** Шапка шкалы — постоянной высоты во всех масштабах (переключение вида не
 *  двигает строки): день — часы рабочего окна, неделя/месяц — дни, год —
 *  только месяцы. */
export const HEADER_HEIGHT = uiPx(40);
export const HEADER_MONTH_HEIGHT = uiPx(20);
export const HEADER_DAY_HEIGHT = HEADER_HEIGHT - HEADER_MONTH_HEIGHT;
/** Высота заголовка группы-подразделения. */
export const GROUP_HEIGHT = uiPx(24);

/** Высота строки сотрудника с `laneCount` дорожками. */
export function rowHeight(laneCount: number): number {
  return Math.max(1, laneCount) * LANE_HEIGHT + ROW_PADDING * 2;
}

/** Верх полосы на дорожке `lane` относительно строки. */
export function barTop(lane: number): number {
  return ROW_PADDING + lane * LANE_HEIGHT + (LANE_HEIGHT - BAR_HEIGHT) / 2;
}

/** Ширина колонки сотрудников и левый край области шкалы — одна величина
 *  (литералы классов: Tailwind собирает только целые имена из исходников). */
export const EMPLOYEE_COLUMN_CLASS = 'w-56';
export const TRACK_OFFSET_CLASS = 'left-56';
/** Наименьшая ширина сетки (колонка сотрудников + шкала): уже — график
 *  скроллится по горизонтали, а не сжимает дни до нечитаемых. */
export const GRID_MIN_WIDTH_CLASS = 'min-w-[54rem]';
/** Липкая ячейка левой колонки: непрозрачная подложка поверх перетаскиваемых полос (`z-10`). */
export const STICKY_CELL_CLASS = 'sticky left-0 z-20 bg-card';
