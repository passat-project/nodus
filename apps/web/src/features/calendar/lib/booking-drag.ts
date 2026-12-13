import type { ResourceBooking } from '@nodus/contracts';

import { applyDrag, type DragEdge } from '../../../shared/ui/timeline/drag-math.js';
import { applyTimeDrag } from '../../../shared/ui/timeline/timeline-hours.js';
import type { GesturePeriod } from '../../../shared/ui/timeline/use-timeline-gestures.js';
import {
  bookingEndDateMinsk,
  isSingleMinskDayBooking,
  isoToMinskParts,
  minskDateTimeToIso,
} from './booking-timeline.js';

/** Результат расчёта переноса/растяжения полосы бронирования на Ганте. */
export interface BookingDragProposal {
  booking: ResourceBooking;
  startsAt: string;
  endsAt: string;
  next: GesturePeriod;
}

/**
 * Вычисляет новое время бронирования по жесту drag/resize на Ганте (#470):
 * - в масштабе «День» двигает время в рамках одних минских суток;
 * - в масштабах «Неделя/Месяц/Год» сдвигает даты, сохраняя время начала/конца.
 */
export function buildBookingDragProposal(
  found: ResourceBooking,
  edge: DragEdge,
  delta: number,
  unit: 'day' | 'slot',
): BookingDragProposal | null {
  if (!found.endsAt || !found.permissions.canEdit) return null;
  const startParts = isoToMinskParts(found.startsAt);
  const endParts = isoToMinskParts(found.endsAt);
  let nextStartsIso: string;
  let nextEndsIso: string;
  let nextPeriod: GesturePeriod;

  if (unit === 'slot') {
    if (!isSingleMinskDayBooking(found.startsAt, found.endsAt)) return null;
    const nextTime = applyTimeDrag(
      { startTime: startParts.time, endTime: endParts.time },
      edge,
      delta,
    );
    nextStartsIso = minskDateTimeToIso(startParts.date, nextTime.startTime);
    nextEndsIso = minskDateTimeToIso(startParts.date, nextTime.endTime);
    nextPeriod = {
      startDate: startParts.date,
      endDate: startParts.date,
      startTime: nextTime.startTime,
      endTime: nextTime.endTime,
    };
  } else {
    const currentVisualEnd = bookingEndDateMinsk(startParts.date, found.endsAt) ?? endParts.date;
    const nextDates = applyDrag(
      { startDate: startParts.date, endDate: currentVisualEnd },
      edge,
      delta,
    );
    const endDateShiftDays = Math.round(
      (Date.parse(`${nextDates.endDate ?? nextDates.startDate}T00:00:00Z`) -
        Date.parse(`${currentVisualEnd}T00:00:00Z`)) /
        86_400_000,
    );
    const shiftedEndMs = Date.parse(found.endsAt) + endDateShiftDays * 86_400_000;
    nextStartsIso = minskDateTimeToIso(nextDates.startDate, startParts.time);
    nextEndsIso = new Date(shiftedEndMs).toISOString();
    nextPeriod = {
      startDate: nextDates.startDate,
      endDate: bookingEndDateMinsk(nextDates.startDate, nextEndsIso) ?? nextDates.startDate,
    };
  }

  if (
    Date.parse(nextEndsIso) <= Date.parse(nextStartsIso) ||
    (nextStartsIso === found.startsAt && nextEndsIso === found.endsAt)
  ) {
    return null;
  }

  return { booking: found, startsAt: nextStartsIso, endsAt: nextEndsIso, next: nextPeriod };
}
