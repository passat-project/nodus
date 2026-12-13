import { z } from 'zod';

/** Максимальный горизонт разворота серии бронирований в днях (#470, Р4). */
export const RECURRENCE_MAX_HORIZON_DAYS = 180;
/** Максимальное число вхождений в одной серии бронирований (#470, Р4). */
export const RECURRENCE_MAX_OCCURRENCES = 100;
/** Часовой пояс компании по умолчанию для расчёта повторений. */
export const DEFAULT_CALENDAR_TIMEZONE = 'Europe/Minsk';

/** Частота повторения бронирования ресурса или встречи. */
export const recurrenceFrequencySchema = z.enum([
  'daily',
  'weekdays',
  'weekly',
  'monthly',
  'yearly',
]);
export type RecurrenceFrequency = z.infer<typeof recurrenceFrequencySchema>;

/**
 * Правило повторения бронирования (#470, Р4):
 * - `daily` — каждые `interval` дней;
 * - `weekdays` — по рабочим дням (пн–пт);
 * - `weekly` — каждые `interval` недель по указанным дням (`byWeekday`: 0=вс..6=сб);
 * - `monthly` — каждые `interval` месяцев с клэмпингом 31-го числа (31 янв → 28/29 фев → 31 мар);
 * - `yearly` — каждые `interval` лет с клэмпингом 29 февраля.
 */
export const recurrenceRuleSchema = z
  .object({
    frequency: recurrenceFrequencySchema,
    interval: z.number().int().min(1).max(52).default(1),
    byWeekday: z.array(z.number().int().min(0).max(6)).max(7).optional(),
    until: z.iso.datetime().nullable().optional(),
    count: z.number().int().min(1).max(RECURRENCE_MAX_OCCURRENCES).nullable().optional(),
  })
  .strict();
export type RecurrenceRule = z.infer<typeof recurrenceRuleSchema>;

/** Развёрнутое вхождение серии в UTC ISO 8601. */
export interface RecurrenceOccurrence {
  startsAt: string;
  endsAt: string;
}

/** Результат разворота правила повторения в горизонте 180 дней / ≤ 100 вхождений. */
export interface ExpandRecurrenceResult {
  occurrences: RecurrenceOccurrence[];
  /** Признак того, что серия была ограничена горизонтом 180 дней или лимитом 100 записей. */
  horizonClipped: boolean;
  /** Фактическая верхняя граница UTC, по которой строилась серия. */
  effectiveUntil: string;
}

/** Локальные компоненты даты и времени в заданной IANA-зоне. */
interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** Кэш форматтеров `Intl.DateTimeFormat` по имени IANA-зоны. */
const formatterCache = new Map<string, Intl.DateTimeFormat>();

/** Возвращает форматтер для разбора UTC-времени в компоненты IANA-зоны. */
function getZonedFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = formatterCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    formatterCache.set(timeZone, fmt);
  }
  return fmt;
}

/** Извлекает локальные календарные компоненты даты в заданной IANA-зоне. */
function toZonedParts(date: Date, timeZone: string): ZonedParts {
  const map = new Map<string, number>();
  for (const part of getZonedFormatter(timeZone).formatToParts(date)) {
    if (part.type !== 'literal') map.set(part.type, Number(part.value));
  }
  return {
    year: map.get('year') ?? date.getUTCFullYear(),
    month: map.get('month') ?? date.getUTCMonth() + 1,
    day: map.get('day') ?? date.getUTCDate(),
    hour: map.get('hour') ?? date.getUTCHours(),
    minute: map.get('minute') ?? date.getUTCMinutes(),
    second: map.get('second') ?? date.getUTCSeconds(),
  };
}

/** Переводит локальную дату/время в IANA-зоне в UTC-метку (с двукратным уточнением смещения). */
function zonedPartsToUtcMs(parts: ZonedParts, timeZone: string): number {
  const wallMs = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  let guess = wallMs;
  for (let i = 0; i < 2; i += 1) {
    const actual = toZonedParts(new Date(guess), timeZone);
    const actualWallMs = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      actual.second,
    );
    const diff = wallMs - actualWallMs;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

/** Число дней в календарном месяце (1..12). */
function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** День недели (0=вс..6=сб) для локального календарного дня. */
function weekdayOf(year: number, month: number, day: number): number {
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/** Добавляет `deltaDays` календарных дней к локальной дате `(year, month, day)`. */
function addCalendarDays(
  year: number,
  month: number,
  day: number,
  deltaDays: number,
): { year: number; month: number; day: number } {
  const dt = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return {
    year: dt.getUTCFullYear(),
    month: dt.getUTCMonth() + 1,
    day: dt.getUTCDate(),
  };
}

/** Потолок вхождений в одном оконном развороте (`window`) — защита от CPU/RAM DoS. */
export const RECURRENCE_MAX_WINDOW_OCCURRENCES = 500;

/** Потолок итераций экспандера за один вызов — страховка event loop на экстремальных датах. */
const RECURRENCE_MAX_ITERATIONS = 5_000;

/**
 * Чистый 0-зависимостный экспандер повторяющихся броней (#470, Р4) и встреч (#471).
 * Разворачивает правило с учётом часового пояса (`Europe/Minsk` по умолчанию),
 * клэмпингом 31-го числа, горизонтом `min(until, startsAt + 180 дней)` и жёсткими потолками
 * вхождений/итераций даже при переданном окне `window`.
 */
export function expandRecurrence(input: {
  startsAt: string;
  durationMinutes: number;
  rule: RecurrenceRule;
  timezone?: string;
  /** Окно чтения встреч [from, to). Без окна материализуем брони (180 дней, 100 шт.). */
  window?: { from: string; to: string };
}): ExpandRecurrenceResult {
  const timeZone = input.timezone ?? DEFAULT_CALENDAR_TIMEZONE;
  const startDate = new Date(input.startsAt);
  const startMs = startDate.getTime();
  const durationMs = Math.max(1, input.durationMinutes) * 60_000;
  const window = input.window;
  const fromMs = window ? Date.parse(window.from) - durationMs : -Infinity;
  const horizonMs = window
    ? Date.parse(window.to) - 1
    : startMs + RECURRENCE_MAX_HORIZON_DAYS * 86_400_000;
  const untilMs = input.rule.until ? Math.min(Date.parse(input.rule.until), horizonMs) : horizonMs;
  if (!Number.isFinite(startMs) || !Number.isFinite(untilMs) || untilMs < startMs) {
    return {
      occurrences: [],
      horizonClipped: false,
      effectiveUntil: Number.isFinite(untilMs) ? new Date(untilMs).toISOString() : input.startsAt,
    };
  }
  const maxCount = Math.min(
    input.rule.count ?? Infinity,
    window ? Infinity : RECURRENCE_MAX_OCCURRENCES,
  );
  const maxReturned = window ? RECURRENCE_MAX_WINDOW_OCCURRENCES : RECURRENCE_MAX_OCCURRENCES;
  const interval = Math.max(1, input.rule.interval ?? 1);
  const origin = toZonedParts(startDate, timeZone);
  // Сохраняем долю секунды `startsAt`, чтобы первое вхождение серии с ненулевыми мс не отсекалось `candidateMs < startMs`.
  const originMs = startDate.getUTCMilliseconds();

  const occurrences: RecurrenceOccurrence[] = [];
  let horizonClipped = false;
  let count = 0;
  let iterations = 0;
  // Пропускаем целые периоды до окна. Серии со счётчиком отсчитываем от начала (≤100).
  const skipDays =
    window && !input.rule.count ? Math.max(0, Math.floor((fromMs - startMs) / 86_400_000) - 2) : 0;
  const maxDays = Math.ceil((untilMs - startMs) / 86_400_000) + 7;

  /** Добавляет вхождение, если оно в пределах `untilMs`, `maxCount` и потолка CPU/RAM. */
  const pushCandidate = (year: number, month: number, day: number): boolean => {
    iterations += 1;
    if (iterations > RECURRENCE_MAX_ITERATIONS || occurrences.length >= maxReturned) {
      horizonClipped = true;
      return false;
    }
    const candidateMs =
      zonedPartsToUtcMs(
        { year, month, day, hour: origin.hour, minute: origin.minute, second: origin.second },
        timeZone,
      ) + originMs;
    if (candidateMs < startMs) return true;
    if (candidateMs > untilMs) {
      if (!input.rule.until || Date.parse(input.rule.until) > horizonMs) {
        horizonClipped = true;
      }
      return false;
    }
    if (count >= maxCount) {
      if (!input.rule.count || input.rule.count > RECURRENCE_MAX_OCCURRENCES) {
        horizonClipped = true;
      }
      return false;
    }
    count += 1;
    if (candidateMs <= fromMs) return true;
    occurrences.push({
      startsAt: new Date(candidateMs).toISOString(),
      endsAt: new Date(candidateMs + durationMs).toISOString(),
    });
    return true;
  };

  if (input.rule.frequency === 'daily') {
    for (let step = Math.floor(skipDays / interval); step <= maxDays; step += 1) {
      const d = addCalendarDays(origin.year, origin.month, origin.day, step * interval);
      if (!pushCandidate(d.year, d.month, d.day)) break;
    }
  } else if (input.rule.frequency === 'weekdays') {
    for (let step = skipDays; step <= maxDays; step += 1) {
      const d = addCalendarDays(origin.year, origin.month, origin.day, step);
      const wd = weekdayOf(d.year, d.month, d.day);
      if (wd === 0 || wd === 6) continue;
      if (!pushCandidate(d.year, d.month, d.day)) break;
    }
  } else if (input.rule.frequency === 'weekly') {
    const originWd = weekdayOf(origin.year, origin.month, origin.day);
    const daysSet = new Set(
      input.rule.byWeekday && input.rule.byWeekday.length > 0 ? input.rule.byWeekday : [originWd],
    );
    // Нормализуем к понедельнику стартовой недели, чтобы interval > 1 шёл ровными неделями.
    const mondayOffset = -((originWd + 6) % 7);
    const monday = addCalendarDays(origin.year, origin.month, origin.day, mondayOffset);
    const maxWeeks = Math.ceil(maxDays / 7) + 2;
    let stopped = false;
    for (
      let week = Math.floor(skipDays / (interval * 7));
      week <= maxWeeks && !stopped;
      week += 1
    ) {
      for (let offset = 0; offset < 7; offset += 1) {
        const d = addCalendarDays(
          monday.year,
          monday.month,
          monday.day,
          week * interval * 7 + offset,
        );
        if (!daysSet.has(weekdayOf(d.year, d.month, d.day))) continue;
        if (!pushCandidate(d.year, d.month, d.day)) {
          stopped = true;
          break;
        }
      }
    }
  } else if (input.rule.frequency === 'monthly') {
    for (let step = Math.floor(skipDays / (interval * 31)); step <= maxDays / 28 + 1; step += 1) {
      const totalMonths = origin.year * 12 + (origin.month - 1) + step * interval;
      const year = Math.floor(totalMonths / 12);
      const month = (totalMonths % 12) + 1;
      const clampedDay = Math.min(origin.day, daysInMonth(year, month));
      if (!pushCandidate(year, month, clampedDay)) break;
    }
  } else {
    // yearly
    for (let step = Math.floor(skipDays / (interval * 366)); step <= maxDays / 365 + 1; step += 1) {
      const year = origin.year + step * interval;
      const clampedDay = Math.min(origin.day, daysInMonth(year, origin.month));
      if (!pushCandidate(year, origin.month, clampedDay)) break;
    }
  }

  return {
    occurrences,
    horizonClipped,
    effectiveUntil: new Date(untilMs).toISOString(),
  };
}
