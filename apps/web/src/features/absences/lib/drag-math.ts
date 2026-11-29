import { shiftAbsenceDate } from '@nodus/contracts';

/** Какую часть полосы тянут: всю (перенос) или один из краёв. */
export type DragEdge = 'move' | 'start' | 'end';

interface Period {
  startDate: string;
  endDate: string | null;
}

/** Смещение указателя в днях: ширина дня — доля ширины шкалы. */
export function dayDelta(deltaPx: number, dayWidthPx: number): number {
  return dayWidthPx > 0 ? Math.round(deltaPx / dayWidthPx) : 0;
}

/**
 * Период после перетаскивания на `delta` дней. Перенос сдвигает обе даты;
 * край двигает одну и упирается в другую (конец не раньше начала). У
 * открытого периода конца нет: перенос двигает начало, правый край не тянется.
 */
export function applyDrag(period: Period, edge: DragEdge, delta: number): Period {
  if (delta === 0) return period;
  const { startDate, endDate } = period;
  if (edge === 'move') {
    return {
      startDate: shiftAbsenceDate(startDate, delta),
      endDate: endDate === null ? null : shiftAbsenceDate(endDate, delta),
    };
  }
  if (edge === 'start') {
    const next = shiftAbsenceDate(startDate, delta);
    return { startDate: endDate !== null && next > endDate ? endDate : next, endDate };
  }
  if (endDate === null) return period;
  const next = shiftAbsenceDate(endDate, delta);
  return { startDate, endDate: next < startDate ? startDate : next };
}
