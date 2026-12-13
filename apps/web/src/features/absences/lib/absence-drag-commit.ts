import type { UpdateAbsenceBody } from '@nodus/contracts';

import { applyDrag, type DragEdge } from '../../../shared/ui/timeline/drag-math.js';
import {
  DAY_SLOTS,
  applyTimeDrag,
  slotToTime,
} from '../../../shared/ui/timeline/timeline-hours.js';

/** Итоговый период и PATCH-дельта после перетаскивания или растяжения полосы отсутствия (#1171). */
export interface DragCommitResult {
  next: {
    startDate: string;
    endDate: string | null;
    startTime?: string | null;
    endTime?: string | null;
  };
  patch: UpdateAbsenceBody;
}

/**
 * Рассчитывает итоговый период и PATCH-дельту по завершении жеста на полосе отсутствия.
 * В масштабе «День» (`unit === 'slot'`) двигает время однодневной записи;
 * в дневных масштабах (`unit === 'day'`) растяжение однодневной записи со временем
 * в многодневную или открытую автоматически сбрасывает время в `null`.
 */
export function buildDragCommit(
  absence: {
    startDate: string;
    endDate: string | null;
    startTime: string | null;
    endTime: string | null;
  },
  edge: DragEdge,
  delta: number,
  unit: 'day' | 'slot' = 'day',
): DragCommitResult | null {
  if (unit === 'slot') {
    if (absence.endDate !== absence.startDate) return null;
    const time = applyTimeDrag(absence, edge, delta);
    if (time.startTime === absence.startTime && time.endTime === absence.endTime) return null;
    if (
      absence.startTime === null &&
      absence.endTime === null &&
      time.startTime === slotToTime(0) &&
      time.endTime === slotToTime(DAY_SLOTS)
    ) {
      return null;
    }
    return {
      next: {
        startDate: absence.startDate,
        endDate: absence.endDate,
        startTime: time.startTime,
        endTime: time.endTime,
      },
      patch: { startTime: time.startTime, endTime: time.endTime },
    };
  }
  const next = applyDrag(absence, edge, delta);
  const hasTime = Boolean(absence.startTime || absence.endTime);
  const becameMultiOrOpen = next.endDate === null || next.startDate !== next.endDate;
  const patch: UpdateAbsenceBody = {
    ...(next.startDate !== absence.startDate ? { startDate: next.startDate } : {}),
    ...(next.endDate !== absence.endDate ? { endDate: next.endDate } : {}),
    ...(hasTime && becameMultiOrOpen ? { startTime: null, endTime: null } : {}),
  };
  if (Object.keys(patch).length === 0) return null;
  return { next, patch };
}
