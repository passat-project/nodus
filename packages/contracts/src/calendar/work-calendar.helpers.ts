import { workCalendarStrings } from '../i18n/ru-work-calendar.js';
import type { WorkCalendarDay } from './work-calendar.schemas.js';

/** Фиксированные государственные праздники Республики Беларусь (9 ежегодных дат). */
export const BELARUS_FIXED_HOLIDAYS: readonly { mmdd: string; name: string }[] = [
  { mmdd: '01-01', name: 'Новый год' },
  { mmdd: '01-02', name: 'Новый год' },
  { mmdd: '01-07', name: 'Рождество Христово (православное)' },
  { mmdd: '03-08', name: 'День женщин' },
  { mmdd: '05-01', name: 'Праздник труда' },
  { mmdd: '05-09', name: 'День Победы' },
  { mmdd: '07-03', name: 'День Независимости Республики Беларусь' },
  { mmdd: '11-07', name: 'День Октябрьской революции' },
  { mmdd: '12-25', name: 'Рождество Христово (католическое)' },
];

/** Строит список из 9 фиксированных ежегодных праздников на указанный год (стартовый сид компании). */
export function buildBelarusFixedHolidays(year: number): WorkCalendarDay[] {
  return BELARUS_FIXED_HOLIDAYS.map(({ mmdd, name }) => ({
    date: `${year}-${mmdd}`,
    kind: 'holiday' as const,
    name,
    recurring: true,
    transferDate: null,
    shortenedMinutes: null,
  }));
}

/** Создаёт пару записей переноса «нерабочий будний ⇄ рабочая суббота». */
function transferPair(offDate: string, workDate: string): [WorkCalendarDay, WorkCalendarDay] {
  const name = workCalendarStrings.transferDefaultName;
  return [
    { date: offDate, kind: 'holiday', name, transferDate: workDate, shortenedMinutes: null },
    { date: workDate, kind: 'workday', name, transferDate: offDate, shortenedMinutes: null },
  ];
}

/** Официальный стартовый производственный календарь РБ на 2025–2027 (праздники, Радуница и переносы Совмина). */
export function buildBelarusPresetYear(year: number): WorkCalendarDay[] {
  const base = buildBelarusFixedHolidays(year);
  if (year === 2025) {
    return sortWorkCalendarDays([
      ...base,
      {
        date: '2025-04-29',
        kind: 'holiday',
        name: 'Радуница',
        transferDate: null,
        shortenedMinutes: null,
      },
      ...transferPair('2025-01-06', '2025-01-11'),
      ...transferPair('2025-04-28', '2025-04-26'),
      ...transferPair('2025-07-04', '2025-07-12'),
      ...transferPair('2025-12-26', '2025-12-20'),
    ]);
  }
  if (year === 2026) {
    return sortWorkCalendarDays([
      ...base,
      {
        date: '2026-04-21',
        kind: 'holiday',
        name: 'Радуница',
        transferDate: null,
        shortenedMinutes: null,
      },
      ...transferPair('2026-04-20', '2026-04-25'),
    ]);
  }
  if (year === 2027) {
    return sortWorkCalendarDays([
      ...base,
      {
        date: '2027-05-11',
        kind: 'holiday',
        name: 'Радуница',
        transferDate: null,
        shortenedMinutes: null,
      },
    ]);
  }
  return sortWorkCalendarDays(base);
}

/** Сортирует массив исключений по возрастанию даты `YYYY-MM-DD`. */
export function sortWorkCalendarDays(days: readonly WorkCalendarDay[]): WorkCalendarDay[] {
  return [...days].sort((a, b) => a.date.localeCompare(b.date));
}

/** Индекс исключений производственного календаря: `YYYY-MM-DD -> WorkCalendarDay`. */
export type WorkCalendarMap = ReadonlyMap<string, WorkCalendarDay>;

/** Строит быстрый Map для O(1)-проверки любой даты в календаре и формулах. */
export function indexWorkCalendar(days: readonly WorkCalendarDay[] | undefined): WorkCalendarMap {
  const map = new Map<string, WorkCalendarDay>();
  if (!days) return map;
  for (const day of days) map.set(day.date, day);
  return map;
}

/** Итоговое состояние календарного дня с учётом производственного календаря. */
export interface ResolvedWorkCalendarDay {
  /** Является ли день выходным (сб/вс без переноса, либо праздник/перенесённый выходной). */
  isDayOff: boolean;
  /** Является ли день субботой или воскресеньем по календарю. */
  isCalendarWeekend: boolean;
  /** Явное праздничное/перенесённое нерабочее исключение. */
  isHolidayOverride: boolean;
  /** Перенесённая рабочая суббота/воскресенье. */
  isWorkdayOverride: boolean;
  /** Исходная запись исключения, если дата переопределена. */
  override: WorkCalendarDay | null;
}

/** Вычисляет статус календарного дня (`YYYY-MM-DD`) с учётом производственного календаря. */
export function resolveWorkCalendarDay(
  isoDate: string,
  map?: WorkCalendarMap,
): ResolvedWorkCalendarDay {
  const weekday = new Date(`${isoDate}T00:00:00.000Z`).getUTCDay();
  const isCalendarWeekend = weekday === 0 || weekday === 6;
  const override = map?.get(isoDate) ?? null;
  if (override?.kind === 'holiday') {
    return {
      isDayOff: true,
      isCalendarWeekend,
      isHolidayOverride: true,
      isWorkdayOverride: false,
      override,
    };
  }
  if (override?.kind === 'workday') {
    return {
      isDayOff: false,
      isCalendarWeekend,
      isHolidayOverride: false,
      isWorkdayOverride: true,
      override,
    };
  }
  return {
    isDayOff: isCalendarWeekend,
    isCalendarWeekend,
    isHolidayOverride: false,
    isWorkdayOverride: false,
    override: null,
  };
}

/** Чистая проверка «является ли день выходным/праздничным» (для формулы `ВЫХОДНОЙ` и UI). */
export function isWorkCalendarDayOff(isoDate: string, map?: WorkCalendarMap): boolean {
  return resolveWorkCalendarDay(isoDate, map).isDayOff;
}

/** Короткая дата `ДД.ММ` для подписи парного переноса. */
function shortDayMonth(isoDate: string): string {
  return `${isoDate.slice(8, 10)}.${isoDate.slice(5, 7)}`;
}

/** Формирует человекочитаемую подпись исключения для тултипов и заголовков Календаря (I15). */
export function formatWorkCalendarDayLabel(override: WorkCalendarDay | null): string | null {
  if (!override) return null;
  if (override.kind === 'workday') {
    if (override.transferDate) {
      return workCalendarStrings.workdayTransferLabel(shortDayMonth(override.transferDate));
    }
    return override.name?.trim() || workCalendarStrings.workdayFallbackLabel;
  }
  if (override.transferDate) {
    return workCalendarStrings.holidayTransferLabel(shortDayMonth(override.transferDate));
  }
  return override.name?.trim() || workCalendarStrings.holidayFallbackLabel;
}

/** Короткая подпись для компактной ячейки месяца (без обрезки, I15). */
export function formatWorkCalendarShortLabel(override: WorkCalendarDay | null): string | null {
  if (!override) return null;
  if (override.kind === 'workday') {
    if (override.transferDate) {
      return workCalendarStrings.workdayShortTransferLabel(shortDayMonth(override.transferDate));
    }
    return override.name?.trim() || workCalendarStrings.workdayShortFallbackLabel;
  }
  if (override.transferDate) {
    return workCalendarStrings.holidayShortTransferLabel(shortDayMonth(override.transferDate));
  }
  return override.name?.trim() || workCalendarStrings.holidayShortFallbackLabel;
}

/** Строка секции «Праздничные и дополнительные выходные» в редакторе календаря. */
export interface WorkCalendarHolidayDraft {
  id: string;
  date: string;
  name: string;
  /** Повторяется каждый год в ту же дату (день и месяц). */
  recurring: boolean;
}

/** Строка секции «Переносы рабочих дней» (пара дат «нерабочий будний ⇄ рабочая суббота»). */
export interface WorkCalendarTransferDraft {
  id: string;
  /** Дата буднего дня, ставшего выходным (может быть пустой для разовой рабочей субботы). */
  offDate: string;
  /** Дата выходного (субботы/воскресенья), ставшего рабочим днём. */
  workDate: string;
  name: string;
}

/** Разделяет плоский список исключений года на секции «Праздники» и «Пары переносов» для редактора. */
export function splitWorkCalendarIntoSections(days: readonly WorkCalendarDay[]): {
  holidays: WorkCalendarHolidayDraft[];
  transfers: WorkCalendarTransferDraft[];
} {
  const sorted = sortWorkCalendarDays(days);
  const byDate = new Map(sorted.map((d) => [d.date, d]));
  const consumed = new Set<string>();
  const holidays: WorkCalendarHolidayDraft[] = [];
  const transfers: WorkCalendarTransferDraft[] = [];

  for (const day of sorted) {
    if (consumed.has(day.date) || day.kind !== 'workday') continue;
    const pairDate = day.transferDate ?? '';
    const pairHoliday = pairDate ? byDate.get(pairDate) : undefined;
    if (pairHoliday && pairHoliday.kind === 'holiday' && !consumed.has(pairHoliday.date)) {
      consumed.add(day.date);
      consumed.add(pairHoliday.date);
      transfers.push({
        id: `tr:${pairHoliday.date}:${day.date}`,
        offDate: pairHoliday.date,
        workDate: day.date,
        name: pairHoliday.name?.trim() || day.name?.trim() || '',
      });
    } else {
      consumed.add(day.date);
      transfers.push({
        id: `tr::${day.date}`,
        offDate: '',
        workDate: day.date,
        name: day.name?.trim() || '',
      });
    }
  }

  for (const day of sorted) {
    if (consumed.has(day.date)) continue;
    consumed.add(day.date);
    holidays.push({
      id: `hol:${day.date}`,
      date: day.date,
      name: day.name?.trim() || '',
      recurring: day.recurring === true,
    });
  }

  holidays.sort((a, b) => a.date.localeCompare(b.date));
  transfers.sort((a, b) => (a.offDate || a.workDate).localeCompare(b.offDate || b.workDate));
  return { holidays, transfers };
}

/** Собирает секции редактора «Праздники» + «Переносы» обратно в плоский массив для API. */
export function mergeWorkCalendarSections(
  holidays: readonly WorkCalendarHolidayDraft[],
  transfers: readonly WorkCalendarTransferDraft[],
): WorkCalendarDay[] {
  const result: WorkCalendarDay[] = [];
  for (const h of holidays) {
    if (!h.date) continue;
    result.push({
      date: h.date,
      kind: 'holiday',
      name: h.name.trim() || null,
      ...(h.recurring ? { recurring: true } : {}),
      transferDate: null,
      shortenedMinutes: null,
    });
  }
  for (const tr of transfers) {
    const label = tr.name.trim() || workCalendarStrings.transferDefaultName;
    if (tr.offDate && tr.workDate) {
      result.push(
        {
          date: tr.offDate,
          kind: 'holiday',
          name: label,
          transferDate: tr.workDate,
          shortenedMinutes: null,
        },
        {
          date: tr.workDate,
          kind: 'workday',
          name: label,
          transferDate: tr.offDate,
          shortenedMinutes: null,
        },
      );
    } else if (tr.workDate) {
      result.push({
        date: tr.workDate,
        kind: 'workday',
        name: tr.name.trim() || null,
        transferDate: null,
        shortenedMinutes: null,
      });
    } else if (tr.offDate) {
      result.push({
        date: tr.offDate,
        kind: 'holiday',
        name: label,
        transferDate: null,
        shortenedMinutes: null,
      });
    }
  }
  return sortWorkCalendarDays(result);
}
