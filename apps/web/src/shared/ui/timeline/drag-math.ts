import { shiftCalendarDate } from '@nodus/contracts';

/** Какую часть полосы тянут: всю (перенос) или один из краёв. */
export type DragEdge = 'move' | 'start' | 'end';

/** Календарный период с опционально открытой датой окончания. */
export interface DragPeriod {
  startDate: string;
  endDate: string | null;
}

/** Смещение указателя в шагах: ширина шага — доля ширины шкалы. */
export function dayDelta(deltaPx: number, dayWidthPx: number): number {
  return dayWidthPx > 0 ? Math.round(deltaPx / dayWidthPx) : 0;
}

/**
 * Период после перетаскивания на `delta` дней. Перенос сдвигает обе даты;
 * край двигает одну и упирается в другую (конец не раньше начала). У
 * открытого периода конца нет: перенос двигает начало, правый край не тянется.
 */
export function applyDrag(period: DragPeriod, edge: DragEdge, delta: number): DragPeriod {
  if (delta === 0) return period;
  const { startDate, endDate } = period;
  if (edge === 'move') {
    return {
      startDate: shiftCalendarDate(startDate, delta),
      endDate: endDate === null ? null : shiftCalendarDate(endDate, delta),
    };
  }
  if (edge === 'start') {
    const next = shiftCalendarDate(startDate, delta);
    return { startDate: endDate !== null && next > endDate ? endDate : next, endDate };
  }
  if (endDate === null) return period;
  const next = shiftCalendarDate(endDate, delta);
  return { startDate, endDate: next < startDate ? startDate : next };
}
