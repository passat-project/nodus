import { calendarDayCount, shiftCalendarDate, ui, type MeetingInterval } from '@nodus/contracts';

import {
  DAY_END_HOUR,
  DAY_START_HOUR,
  timeToMinutes,
} from '../../../shared/ui/timeline/timeline-hours.js';
import { isoToMinskParts, minskDateTimeToIso } from './booking-timeline.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const QUARTER = HOUR / 4;
const iso = (ms: number) => new Date(ms).toISOString();
const day = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', timeZone: 'UTC' });
type Period = MeetingInterval & { allDay: boolean };

export interface AvailabilityScale {
  origin: number;
  span: number;
  /** Число дневных ячеек у шкалы по дням; у шкалы по часам — ноль. */
  days: number;
  /** Шаг чипа: четверть часа на шкале по часам, полчаса или час — по дням. У встречи на весь день его нет. */
  step: number | null;
  /** Положение внутренних линий сетки, проценты ширины. */
  lines: number[];
  labels: { at: number; text: string; align: 'start' | 'center' | 'end' }[];
}

/** Последний календарный день периода: окончание ровно в полночь относится к предыдущему дню. */
function lastDay({ startsAt, endsAt }: MeetingInterval) {
  const end = Math.max(Date.parse(startsAt), Date.parse(endsAt) - 1);
  return isoToMinskParts(iso(end)).date;
}

/** Шкала занятости: встреча в пределах дня — по часам, на несколько дней — по дням. */
export function availabilityScale(period: Period): AvailabilityScale {
  const start = isoToMinskParts(period.startsAt);
  const last = lastDay(period);
  const midnight = Date.parse(minskDateTimeToIso(start.date, '00:00'));
  if (start.date !== last) {
    const count = calendarDayCount(start.date, last);
    const every = count > 7 ? 2 : 1;
    return {
      origin: midnight,
      span: count * DAY,
      days: count,
      step: period.allDay ? null : count > 3 ? HOUR : HOUR / 2,
      lines: Array.from({ length: count - 1 }, (_, i) => ((i + 1) * 100) / count),
      labels: Array.from({ length: count }, (_, i) => i)
        .filter((i) => i % every === 0)
        .map((i) => {
          const date = shiftCalendarDate(start.date, i);
          const number = Number(date.slice(-2));
          const weekday = ui.common.weekdaysShort[(new Date(date).getUTCDay() + 6) % 7];
          return {
            at: ((i + 0.5) * 100) / count,
            text: count > 7 ? String(number) : `${weekday} ${number}`,
            align: 'center' as const,
          };
        }),
    };
  }
  const endMinutes = (Date.parse(period.endsAt) - midnight) / 60_000;
  const first = period.allDay
    ? DAY_START_HOUR
    : Math.min(DAY_START_HOUR, Math.floor(timeToMinutes(start.time) / 60));
  const end = period.allDay
    ? DAY_END_HOUR
    : Math.max(DAY_END_HOUR, Math.min(24, Math.ceil(endMinutes / 60)));
  const hours = end - first;
  const every = hours > 14 ? 2 : 1;
  return {
    origin: midnight + first * HOUR,
    span: hours * HOUR,
    days: 0,
    step: period.allDay ? null : QUARTER,
    lines: Array.from({ length: hours - 1 }, (_, i) => ((i + 1) * 100) / hours),
    labels: Array.from({ length: hours + 1 }, (_, i) => i)
      .filter((i) => i === hours || (i % every === 0 && (every === 1 || i < hours - 1)))
      .map((i) => ({
        at: (i * 100) / hours,
        text: String(first + i).padStart(2, '0'),
        align: i === 0 ? ('start' as const) : i === hours ? ('end' as const) : ('center' as const),
      })),
  };
}

/** Положение интервала на шкале в процентах; интервал целиком за её пределами не рисуется. */
export function scaleBar(scale: AvailabilityScale, { startsAt, endsAt }: MeetingInterval) {
  const at = (value: string) => ((Date.parse(value) - scale.origin) * 100) / scale.span;
  const left = Math.max(0, at(startsAt));
  const right = Math.min(100, at(endsAt));
  return right > left ? { left: `${left}%`, width: `${right - left}%` } : null;
}

export type ChipEdge = 'move' | 'start' | 'end';

/**
 * Новое время встречи при перетаскивании чипа: границы встают на четверти часа и не выходят
 * за окно шкалы. `shift` — смещение курсора от точки захвата в миллисекундах шкалы.
 */
export function dragPeriod(
  scale: AvailabilityScale,
  period: MeetingInterval,
  edge: ChipEdge,
  shift: number,
): MeetingInterval {
  const { step, origin } = scale;
  if (!step) return period;
  const start = Date.parse(period.startsAt);
  const end = Date.parse(period.endsAt);
  const limit = origin + scale.span;
  const snap = (at: number) => origin + Math.round((at - origin) / step) * step;
  const within = (at: number, min: number, max: number) => Math.min(max, Math.max(min, at));
  if (edge === 'start')
    return {
      startsAt: iso(within(snap(start + shift), origin, end - step)),
      endsAt: period.endsAt,
    };
  if (edge === 'end')
    return {
      startsAt: period.startsAt,
      endsAt: iso(within(snap(end + shift), start + step, limit)),
    };
  const length = end - start;
  if (length > scale.span) return period;
  const next = within(snap(start + shift), origin, limit - length);
  return { startsAt: iso(next), endsAt: iso(next + length) };
}

/** Клик по шкале ставит встречу в начало получаса под курсором, длительность сохраняется. */
export function placePeriod(
  scale: AvailabilityScale,
  period: MeetingInterval,
  ratio: number,
): MeetingInterval {
  if (!scale.step) return period;
  const slot = scale.step * 2;
  const at = scale.origin + Math.floor((ratio * scale.span) / slot) * slot;
  return dragPeriod(scale, period, 'move', at - Date.parse(period.startsAt));
}

export interface DayLoad {
  index: number;
  date: string;
  minutes: number;
  /** Занятость этого дня пересекается с самой встречей. */
  clash: boolean;
}

/**
 * Шкала по дням не рисует получасовые встречи тонкими штрихами: по каждому дню считается,
 * сколько времени занято, и день показывается одной ячейкой.
 */
export function dayLoads(
  scale: AvailabilityScale,
  busy: MeetingInterval[],
  period: MeetingInterval,
): DayLoad[] {
  const from = Date.parse(period.startsAt);
  const to = Date.parse(period.endsAt);
  const loads: DayLoad[] = [];
  for (let index = 0; index < scale.days; index++) {
    const start = scale.origin + index * DAY;
    const parts = busy
      .map((b) => [
        Math.max(start, Date.parse(b.startsAt)),
        Math.min(start + DAY, Date.parse(b.endsAt)),
      ])
      .filter(([a, b]) => b! > a!)
      .sort((a, b) => a[0]! - b[0]!);
    if (!parts.length) continue;
    let total = 0;
    let edge = start;
    for (const [a, b] of parts) {
      if (b! > edge) total += b! - Math.max(a!, edge);
      edge = Math.max(edge, b!);
    }
    loads.push({
      index,
      date: day.format(new Date(isoToMinskParts(iso(start)).date)),
      minutes: Math.round(total / 60_000),
      clash: parts.some(([a, b]) => a! < to && b! > from),
    });
  }
  return loads;
}

/** Подпись выбранного периода над шкалой: «11 дек. · 12:00–15:00» или «14 дек. 09:00 – 17 дек. 18:00». */
export function periodCaption(period: Period): string {
  const start = isoToMinskParts(period.startsAt);
  const last = lastDay(period);
  const date = (value: string) => day.format(new Date(value));
  if (start.date === last) {
    const end = isoToMinskParts(period.endsAt).time;
    const hours = period.allDay ? ui.calendar.meetings.allDay : `${start.time}–${end}`;
    return `${date(start.date)} · ${hours}`;
  }
  if (period.allDay) return ui.common.weekRange(date(start.date), date(last));
  const end = isoToMinskParts(period.endsAt);
  return ui.common.weekRange(`${date(start.date)} ${start.time}`, `${date(end.date)} ${end.time}`);
}
