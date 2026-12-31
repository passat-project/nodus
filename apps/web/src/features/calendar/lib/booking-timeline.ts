import {
  DEFAULT_CALENDAR_TIMEZONE,
  ui,
  type Resource,
  type ResourceBooking,
  type ResourceType,
} from '@nodus/contracts';

import {
  assignLanes,
  clipBar,
  type TimelineBar,
} from '../../../shared/ui/timeline/timeline-bars.js';
import { minutesToTime, timeToMinutes } from '../../../shared/ui/timeline/timeline-hours.js';
import type { Timeline } from '../../../shared/ui/timeline/timeline-scale.js';

/** Полоса бронирования на диаграмме Ганта ресурсов. */
export interface ResourceRowBar {
  booking: ResourceBooking;
  bar: TimelineBar;
  lane: number;
  startDate: string;
  endDate: string | null;
  startTime: string;
  endTime: string | null;
}

/** Строка ресурса внутри группы типа на диаграмме Ганта. */
export interface ResourceTimelineRow {
  resource: Resource;
  type: ResourceType;
  bars: ResourceRowBar[];
  laneCount: number;
}

/** Сворачиваемая группа строк по типу ресурса. */
export interface ResourceTimelineGroup {
  type: ResourceType;
  rows: ResourceTimelineRow[];
}

/** Кэш форматтера даты/времени в часовом поясе компании (`Europe/Minsk`). */
const minskFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: DEFAULT_CALENDAR_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** Разбирает UTC ISO datetime в локальные `YYYY-MM-DD` и `HH:MM` в поясе `Europe/Minsk`. */
export function isoToMinskParts(iso: string): { date: string; time: string } {
  const parts = new Map<string, string>();
  for (const p of minskFmt.formatToParts(new Date(iso))) {
    if (p.type !== 'literal') parts.set(p.type, p.value);
  }
  return {
    date: `${parts.get('year')}-${parts.get('month')}-${parts.get('day')}`,
    time: `${parts.get('hour')}:${parts.get('minute')}`,
  };
}

/** Собирает UTC ISO datetime из локальной даты `YYYY-MM-DD` и времени `HH:MM` в `Europe/Minsk` (UTC+3). */
export function minskDateTimeToIso(date: string, time: string): string {
  return new Date(`${date}T${time}:00+03:00`).toISOString();
}

/** Извлекает локальную календарную дату `YYYY-MM-DD` из `Date` пикера (настенные часы устройства). */
export function minskLocalIsoDay(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Преобразует UTC ISO datetime в `Date` с настенными часами `Europe/Minsk` для `DateTimePicker`. */
export function minskPickerDate(iso: string): Date {
  const { date, time } = isoToMinskParts(iso);
  return new Date(`${date}T${time}:00`);
}

/** Преобразует `Date` из `DateTimePicker` (настенные часы `Europe/Minsk`) обратно в UTC ISO datetime. */
export function minskPickerIso(date: Date): string {
  return minskDateTimeToIso(
    minskLocalIsoDay(date),
    minutesToTime(date.getHours() * 60 + date.getMinutes()),
  );
}

/** Форматтер короткой даты и времени (`ДД.ММ.ГГГГ, ЧЧ:ММ`) строго в часовом поясе компании (`Europe/Minsk`). */
const minskDateTimeShortFmt = new Intl.DateTimeFormat('ru-RU', {
  timeZone: DEFAULT_CALENDAR_TIMEZONE,
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

/** Форматирует UTC ISO datetime как «03.09.2026, 17:00» строго в часовом поясе `Europe/Minsk`. */
export function formatMinskDateTimeShort(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return minskDateTimeShortFmt.format(date);
}

/**
 * Вычисляет локальную дату окончания полуоткрытого интервала `[startsAt, endsAt)`:
 * если конец ровно в `00:00` следующего дня, сдвиг `-1 мс` относит его к предыдущему дню.
 */
export function bookingEndDateMinsk(startDate: string, endsAt: string | null): string | null {
  if (endsAt === null) return null;
  const adjusted = isoToMinskParts(new Date(Date.parse(endsAt) - 1).toISOString());
  return adjusted.date < startDate ? startDate : adjusted.date;
}

/** Проверяет, лежит ли интервал строго в пределах одного календарного дня `Europe/Minsk` (для часового drag). */
export function isSingleMinskDayBooking(startsAt: string, endsAt: string | null): boolean {
  if (endsAt === null) return false;
  return isoToMinskParts(startsAt).date === isoToMinskParts(endsAt).date;
}

/** Короткий форматтер даты («13 дек») в часовом поясе компании для текущего года. */
const shortDateFmt = new Intl.DateTimeFormat('ru-RU', {
  timeZone: DEFAULT_CALENDAR_TIMEZONE,
  day: 'numeric',
  month: 'short',
});
/** Форматтер полной даты («13.12.2027») в часовом поясе компании для другого года (#2078). */
const fullDateFmt = new Intl.DateTimeFormat('ru-RU', {
  timeZone: DEFAULT_CALENDAR_TIMEZONE,
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

/** Форматирует дату в часовом поясе компании: текущий год — «13 дек», другой — «13.12.2027». */
function formatMinskBarDay(iso: string, minskDate: string, nowYear: string): string {
  const date = new Date(iso);
  return minskDate.slice(0, 4) !== nowYear
    ? fullDateFmt.format(date)
    : shortDateFmt.format(date).replace('.', '');
}

/** Форматирует дату и время для нижней строки двухстрочной полосы бронирования (#470, #2078). */
export function formatBookingBarPeriod(
  startsAt: string,
  endsAt: string | null,
  now: Date = new Date(),
): { compact: string; full: string } {
  const nowYear = isoToMinskParts(now.toISOString()).date.slice(0, 4);
  const start = isoToMinskParts(startsAt);
  const startDay = formatMinskBarDay(startsAt, start.date, nowYear);
  if (endsAt === null) {
    return {
      compact: ui.calendar.resources.openEndedFromShort(startDay),
      full: ui.calendar.resources.openEndedFromFull(startDay, start.time),
    };
  }
  const end = isoToMinskParts(endsAt);
  if (start.date === end.date) {
    return {
      compact: `${start.time}–${end.time}`,
      full: `${startDay}, ${start.time}–${end.time}`,
    };
  }
  const endDay = formatMinskBarDay(endsAt, end.date, nowYear);
  return {
    compact: `${startDay}–${endDay}`,
    full: `${startDay} ${start.time} – ${endDay} ${end.time}`,
  };
}

/**
 * Раскладывает типы, ресурсы и бронирования по группам и дорожкам Ганта (#470):
 * - учитывает `quantity > 1` (дорожки по `slotIndex` либо жадная раскладка `assignLanes`);
 * - для бессрочных выдач (`endsAt === null`) тянет полосу с затухающим краем;
 * - фильтрует по выбранному типу и пресетам (`my_bookings` / `my_trips`).
 */
export function buildResourceTimelineGroups(input: {
  types: readonly ResourceType[];
  resources: readonly Resource[];
  bookings: readonly ResourceBooking[];
  timeline: Timeline;
  today: string;
  selectedTypeId: string | null;
}): ResourceTimelineGroup[] {
  const bookingsByResource = new Map<string, ResourceBooking[]>();
  for (const booking of input.bookings) {
    if (booking.status === 'cancelled' || booking.status === 'rejected') continue;
    const list = bookingsByResource.get(booking.resourceId);
    if (list) list.push(booking);
    else bookingsByResource.set(booking.resourceId, [booking]);
  }

  const types = (
    input.selectedTypeId
      ? input.types.filter((t) => t.id === input.selectedTypeId)
      : [...input.types]
  ).sort((a, b) => {
    if (a.code === 'meeting_rooms' && b.code !== 'meeting_rooms') return -1;
    if (b.code === 'meeting_rooms' && a.code !== 'meeting_rooms') return 1;
    return a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'ru');
  });

  const groups: ResourceTimelineGroup[] = [];
  for (const type of types) {
    const typeResources = input.resources
      .filter((r) => r.typeId === type.id)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'ru'));

    const rows: ResourceTimelineRow[] = typeResources.map((resource) => {
      const rawBookings = bookingsByResource.get(resource.id) ?? [];
      const clipped: Omit<ResourceRowBar, 'lane'>[] = [];
      for (const booking of rawBookings) {
        const start = isoToMinskParts(booking.startsAt);
        // Полуоткрытый интервал `[startsAt, endsAt)`: если конец ровно в 00:00 следующего дня, считаем предыдущий день.
        const endDate = bookingEndDateMinsk(start.date, booking.endsAt);
        const exactEnd = booking.endsAt !== null ? isoToMinskParts(booking.endsAt) : null;
        const bar = clipBar({ startDate: start.date, endDate }, input.timeline, input.today, {
          extendOpenToWindowEnd: booking.endsAt === null,
        });
        if (!bar) continue;
        // В масштабе «День» обрезаем многодневные брони по границам просматриваемого дня `timeline.from`.
        const dayViewStart =
          input.timeline.scale === 'day' && start.date < input.timeline.from ? '08:00' : start.time;
        let dayViewEnd: string | null = null;
        if (exactEnd !== null) {
          if (input.timeline.scale === 'day') {
            dayViewEnd = exactEnd.date > input.timeline.from ? '20:00' : exactEnd.time;
          } else {
            dayViewEnd = exactEnd.date === start.date ? exactEnd.time : '20:00';
          }
        }
        clipped.push({
          booking,
          bar,
          startDate: start.date,
          endDate,
          startTime: dayViewStart,
          endTime: dayViewEnd,
        });
      }

      // В масштабе «День» для пуловых ресурсов (`quantity > 1`) дорожка соответствует `slotIndex`;
      // в масштабах «Неделя/Месяц/Год» раскладываем жадно, чтобы последовательные брони одного дня не перекрывались.
      if (resource.quantity > 1 && input.timeline.scale === 'day') {
        const bars: ResourceRowBar[] = clipped.map((item) => ({
          ...item,
          lane: Math.min(resource.quantity - 1, Math.max(0, item.booking.slotIndex)),
        }));
        const maxLane = bars.reduce((acc, item) => Math.max(acc, item.lane), 0);
        return { resource, type, bars, laneCount: Math.max(1, maxLane + 1) };
      }

      // В масштабе «День» раскладываем дорожки по минутным интервалам (стык 10:00/10:00 — в одну строку).
      const laneIntervals =
        input.timeline.scale === 'day'
          ? clipped.map((item) => {
              const startMin = timeToMinutes(item.startTime);
              const endMin = timeToMinutes(item.endTime ?? '20:00');
              return {
                startIndex: startMin,
                endIndex: Math.max(startMin, endMin - 1),
              };
            })
          : clipped.map((item) => item.bar);
      const { lanes, laneCount } = assignLanes(laneIntervals);
      const bars: ResourceRowBar[] = clipped.map((item, idx) => ({
        ...item,
        lane: lanes[idx] ?? 0,
      }));
      return { resource, type, bars, laneCount };
    });

    if (rows.length > 0 || input.selectedTypeId === type.id) {
      groups.push({ type, rows });
    }
  }
  return groups;
}
