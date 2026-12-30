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
export const workCalendarDaySchema = z
  .object({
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
  })
  .strict();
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
  .strict()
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
export const workCalendarResponseSchema = z
  .object({
    days: z.array(workCalendarDaySchema),
  })
  .strict();
export type WorkCalendarResponse = z.infer<typeof workCalendarResponseSchema>;

/** Параметр `:year` маршрута `PUT /api/v1/calendar/work-calendar/:year`. */
export const workCalendarYearParamSchema = z
  .object({
    year: z.coerce.number().int().min(WORK_CALENDAR_YEAR_MIN).max(WORK_CALENDAR_YEAR_MAX),
  })
  .strict();

/** Тело запроса `PUT /api/v1/calendar/work-calendar/:year` — полная замена исключений года. */
export const putWorkCalendarYearBodySchema = z
  .object({
    days: z.array(workCalendarDaySchema).max(WORK_CALENDAR_MAX_DAYS_PER_YEAR),
  })
  .strict()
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

export {
  BELARUS_FIXED_HOLIDAYS,
  buildBelarusFixedHolidays,
  buildBelarusPresetYear,
  formatWorkCalendarDayLabel,
  formatWorkCalendarShortLabel,
  indexWorkCalendar,
  isWorkCalendarDayOff,
  mergeWorkCalendarSections,
  resolveWorkCalendarDay,
  sortWorkCalendarDays,
  splitWorkCalendarIntoSections,
  type ResolvedWorkCalendarDay,
  type WorkCalendarHolidayDraft,
  type WorkCalendarMap,
  type WorkCalendarTransferDraft,
} from './work-calendar.helpers.js';
