import { z } from 'zod';

/** Допустимый год производственного календаря. */
export const WORK_CALENDAR_YEAR_MIN = 2020;
export const WORK_CALENDAR_YEAR_MAX = 2100;

/** Максимальное число исключений в одном году (страховка от злоупотреблений). */
export const WORK_CALENDAR_MAX_DAYS_PER_YEAR = 120;

/** Максимальное окно дат для диапазонного чтения календаря (~5 лет). */
export const WORK_CALENDAR_MAX_RANGE_DAYS = 1900;

/** Формат календарной даты YYYY-MM-DD с проверкой реального числа месяца. */
const ISO_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Проверяет, что строка является валидной календарной датой `YYYY-MM-DD`. */
export function isValidWorkCalendarDate(value: string): boolean {
  const m = ISO_DAY_RE.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

/** Zod-схема валидной календарной даты `YYYY-MM-DD`. */
export const workCalendarDateSchema = z
  .string()
  .regex(ISO_DAY_RE, 'Дата должна быть в формате ГГГГ-ММ-ДД')
  .refine(isValidWorkCalendarDate, 'Некорректная календарная дата');

/**
 * Тип исключения в производственном календаре (#2061):
 * - `holiday` — праздничный или перенесённый нерабочий день (выходной, выделяется красным);
 * - `workday` — рабочая суббота/воскресенье по переносу (будний день, не выделяется красным).
 * Задел #2062 расширит перечисление значением `shortened` для сокращённых предпраздничных дней.
 */
export const workCalendarDayKindSchema = z.enum(['holiday', 'workday']);
export type WorkCalendarDayKind = z.infer<typeof workCalendarDayKindSchema>;

/** Одна запись исключения производственного календаря компании. */
export const workCalendarDaySchema = z.object({
  date: workCalendarDateSchema,
  kind: workCalendarDayKindSchema,
  /** Название праздника или комментарий к переносу (опционально). */
  name: z.string().trim().max(120).nullable().optional(),
  /** Повторять ежегодно в тот же день и месяц (для фиксированных праздников). */
  recurring: z.boolean().optional(),
  /** Парная дата переноса: для `holiday` — рабочая суббота, для `workday` — исходный будний день. */
  transferDate: workCalendarDateSchema.nullable().optional(),
  /** Резерв под сокращённые предпраздничные дни (#2062): на сколько минут сокращён рабочий день. */
  shortenedMinutes: z.number().int().min(1).max(480).nullable().optional(),
});
export type WorkCalendarDay = z.infer<typeof workCalendarDaySchema>;

/** Query-параметры `GET /api/v1/calendar/work-calendar`. */
export const workCalendarQuerySchema = z
  .object({
    year: z.coerce
      .number()
      .int()
      .min(WORK_CALENDAR_YEAR_MIN)
      .max(WORK_CALENDAR_YEAR_MAX)
      .optional(),
    from: workCalendarDateSchema.optional(),
    to: workCalendarDateSchema.optional(),
  })
  .superRefine((val, ctx) => {
    if ((val.from && !val.to) || (!val.from && val.to)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Необходимо указать обе границы диапазона: from и to',
        path: [val.from ? 'to' : 'from'],
      });
    }
    if (val.from && val.to && val.from > val.to) {
      ctx.addIssue({
        code: 'custom',
        message: 'Дата начала не может быть позже даты окончания',
        path: ['to'],
      });
    }
  });
export type WorkCalendarQuery = z.infer<typeof workCalendarQuerySchema>;

/** Ответ `GET /api/v1/calendar/work-calendar` и `PUT /api/v1/calendar/work-calendar/:year`. */
export const workCalendarResponseSchema = z.object({
  days: z.array(workCalendarDaySchema),
});
export type WorkCalendarResponse = z.infer<typeof workCalendarResponseSchema>;

/** Параметр `:year` маршрута `PUT /api/v1/calendar/work-calendar/:year`. */
export const workCalendarYearParamSchema = z.object({
  year: z.coerce.number().int().min(WORK_CALENDAR_YEAR_MIN).max(WORK_CALENDAR_YEAR_MAX),
});

/** Тело запроса `PUT /api/v1/calendar/work-calendar/:year` — полная замена исключений года. */
export const putWorkCalendarYearBodySchema = z
  .object({
    days: z.array(workCalendarDaySchema).max(WORK_CALENDAR_MAX_DAYS_PER_YEAR),
  })
  .superRefine((body, ctx) => {
    const seen = new Set<string>();
    for (let i = 0; i < body.days.length; i += 1) {
      const date = body.days[i]!.date;
      if (seen.has(date)) {
        ctx.addIssue({
          code: 'custom',
          message: `Дата ${date} указана более одного раза`,
          path: ['days', i, 'date'],
        });
      }
      seen.add(date);
    }
  });
export type PutWorkCalendarYearBody = z.infer<typeof putWorkCalendarYearBodySchema>;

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
      {
        date: '2025-01-06',
        kind: 'holiday',
        name: 'Перенос рабочего дня',
        transferDate: '2025-01-11',
        shortenedMinutes: null,
      },
      {
        date: '2025-01-11',
        kind: 'workday',
        name: 'Перенос рабочего дня',
        transferDate: '2025-01-06',
        shortenedMinutes: null,
      },
      {
        date: '2025-04-28',
        kind: 'holiday',
        name: 'Перенос рабочего дня',
        transferDate: '2025-04-26',
        shortenedMinutes: null,
      },
      {
        date: '2025-04-26',
        kind: 'workday',
        name: 'Перенос рабочего дня',
        transferDate: '2025-04-28',
        shortenedMinutes: null,
      },
      {
        date: '2025-07-04',
        kind: 'holiday',
        name: 'Перенос рабочего дня',
        transferDate: '2025-07-12',
        shortenedMinutes: null,
      },
      {
        date: '2025-07-12',
        kind: 'workday',
        name: 'Перенос рабочего дня',
        transferDate: '2025-07-04',
        shortenedMinutes: null,
      },
      {
        date: '2025-12-26',
        kind: 'holiday',
        name: 'Перенос рабочего дня',
        transferDate: '2025-12-20',
        shortenedMinutes: null,
      },
      {
        date: '2025-12-20',
        kind: 'workday',
        name: 'Перенос рабочего дня',
        transferDate: '2025-12-26',
        shortenedMinutes: null,
      },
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
      {
        date: '2026-04-20',
        kind: 'holiday',
        name: 'Перенос рабочего дня',
        transferDate: '2026-04-25',
        shortenedMinutes: null,
      },
      {
        date: '2026-04-25',
        kind: 'workday',
        name: 'Перенос рабочего дня',
        transferDate: '2026-04-20',
        shortenedMinutes: null,
      },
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

/** Формирует человекочитаемую подпись исключения для тултипов и заголовков Календаря. */
export function formatWorkCalendarDayLabel(override: WorkCalendarDay | null): string | null {
  if (!override) return null;
  if (override.kind === 'workday') {
    if (override.transferDate) {
      return `Рабочий день (перенос с ${shortDayMonth(override.transferDate)})`;
    }
    return override.name?.trim() || 'Рабочий выходной';
  }
  if (override.transferDate) {
    return `Выходной (перенос на ${shortDayMonth(override.transferDate)})`;
  }
  return override.name?.trim() || 'Праздничный день';
}

/** Короткая подпись для компактной ячейки месяца (без обрезки). */
export function formatWorkCalendarShortLabel(override: WorkCalendarDay | null): string | null {
  if (!override) return null;
  if (override.kind === 'workday') {
    if (override.transferDate) return `Перенос с ${shortDayMonth(override.transferDate)}`;
    return override.name?.trim() || 'Рабочий';
  }
  if (override.transferDate) return `Перенос на ${shortDayMonth(override.transferDate)}`;
  return override.name?.trim() || 'Праздник';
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

  // 1. Сначала собираем пары переносов (workday + связанный holiday, либо holiday с transferDate).
  for (const day of sorted) {
    if (consumed.has(day.date)) continue;
    if (day.kind === 'workday') {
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
  }

  // 2. Оставшиеся holiday (включая одиночные с битой ссылкой) идут в секцию праздников.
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
    const label = tr.name.trim() || 'Перенос рабочего дня';
    if (tr.offDate && tr.workDate) {
      result.push({
        date: tr.offDate,
        kind: 'holiday',
        name: label,
        transferDate: tr.workDate,
        shortenedMinutes: null,
      });
      result.push({
        date: tr.workDate,
        kind: 'workday',
        name: label,
        transferDate: tr.offDate,
        shortenedMinutes: null,
      });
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
