import {
  companyDate,
  DEFAULT_COMPANY_TIMEZONE,
  TIME_ENTRY_COMMENT_MAX,
  ui,
} from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { MAX_TIME_ENTRY_MINUTES } from '../lib/minutes.js';
import { parseIsoDate } from '../ui/date-time-grid.js';

/** Черновик ручной записи времени (парящая карточка «Учёт времени», окно перехода, мобильный; #1374). */
export interface TimeEntryDraft {
  /** Часы (строка цифр 0–24). */
  hours: string;
  /** Минуты (строка цифр 0–59). */
  minutes: string;
  /** Комментарий к трудозатратам. */
  comment: string;
  /** Календарная дата работы `YYYY-MM-DD`; пустая строка означает «сегодня» по часовому поясу компании. */
  date: string;
}

/** Причина невалидности черновика ручной записи времени (#866, #1374, #1967). */
export type TimeEntryError = 'format' | 'limit' | 'future' | 'comment';

/** Пустой черновик ручной записи времени (дата — сегодня по часовому поясу компании). */
export const EMPTY_TIME_ENTRY: TimeEntryDraft = {
  hours: '',
  minutes: '',
  comment: '',
  date: '',
};

/** Возвращает часовой пояс компании: явный аргумент → профиль текущего пользователя → `Europe/Minsk` (#1967). */
export function resolveCompanyTimeZone(explicit?: string): string {
  const fromArg = explicit?.trim();
  if (fromArg) return fromArg;
  const fromUser = useAuthStore.getState?.()?.user?.companyTimezone?.trim();
  return fromUser || DEFAULT_COMPANY_TIMEZONE;
}

/** Создаёт черновик для редактирования или предзаполнения записи времени (#1374). */
export function createTimeEntryDraft(initial?: {
  minutes?: number;
  date?: string;
  comment?: string | null;
}): TimeEntryDraft {
  if (!initial) return { ...EMPTY_TIME_ENTRY };
  const total = initial.minutes ?? 0;
  const h = Math.floor(total / 60);
  const m = total % 60;
  return {
    hours: h > 0 ? String(h) : '',
    minutes: m > 0 ? String(m) : '',
    comment: initial.comment ?? '',
    date: initial.date ?? '',
  };
}

/** Есть ли непустой ввод в часах или минутах. */
export function timeEntryHasInput(draft: TimeEntryDraft): boolean {
  return draft.hours.trim().length > 0 || draft.minutes.trim().length > 0;
}

/** Разбирает часы и минуты черновика в минуты `1..1440` либо причину отказа. */
function parseDraftMinutes(
  draft: TimeEntryDraft,
): { ok: true; minutes: number } | { ok: false; reason: 'empty' | 'format' | 'limit' } {
  const rawH = draft.hours.trim();
  const rawM = draft.minutes.trim();
  if (!rawH && !rawM) return { ok: false, reason: 'empty' };
  if ((rawH && !/^\d+$/.test(rawH)) || (rawM && !/^\d+$/.test(rawM))) {
    return { ok: false, reason: 'format' };
  }
  const h = rawH ? Number(rawH) : 0;
  const m = rawM ? Number(rawM) : 0;
  if (!Number.isInteger(h) || !Number.isInteger(m) || m > 59) {
    return { ok: false, reason: 'format' };
  }
  const total = h * 60 + m;
  if (total < 1) return { ok: false, reason: 'format' };
  if (total > MAX_TIME_ENTRY_MINUTES) return { ok: false, reason: 'limit' };
  return { ok: true, minutes: total };
}

/** Возвращает фактическую дату черновика (`YYYY-MM-DD`, пустая → сегодня в часовом поясе компании, #1967). */
export function resolveDraftDate(
  draft: TimeEntryDraft,
  now: Date = new Date(),
  timeZone?: string,
): string {
  return draft.date.trim() || companyDate(now, resolveCompanyTimeZone(timeZone));
}

/** Тело записи времени из черновика: минуты 1..1440, дата по поясу компании (не в будущем), комментарий ≤ 500 символов. */
export function timeEntryBody(
  draft: TimeEntryDraft,
  now: Date = new Date(),
  timeZone?: string,
): { minutes: number; date: string; comment?: string } | null {
  const parsed = parseDraftMinutes(draft);
  if (!parsed.ok) return null;
  const tz = resolveCompanyTimeZone(timeZone);
  const today = companyDate(now, tz);
  const date = resolveDraftDate(draft, now, tz);
  if (!parseIsoDate(date) || date > today) return null;
  const comment = draft.comment.trim();
  if (comment.length > TIME_ENTRY_COMMENT_MAX) return null;
  return {
    minutes: parsed.minutes,
    date,
    ...(comment ? { comment } : {}),
  };
}

/**
 * Причина, по которой ввод не станет записью времени (#866, #1374, #1967):
 * `format` — неверные числа/минуты > 59, `limit` — больше 24 часов,
 * `future` — дата позже сегодня по поясу компании, `comment` — комментарий длиннее 500 символов,
 * `null` — пусто или валидно.
 */
export function timeEntryError(
  draft: TimeEntryDraft,
  now: Date = new Date(),
  timeZone?: string,
): TimeEntryError | null {
  const tz = resolveCompanyTimeZone(timeZone);
  const today = companyDate(now, tz);
  const date = resolveDraftDate(draft, now, tz);
  if (!parseIsoDate(date)) return 'format';
  if (date > today) return 'future';
  if (draft.comment.trim().length > TIME_ENTRY_COMMENT_MAX) return 'comment';
  if (!timeEntryHasInput(draft)) return null;
  const parsed = parseDraftMinutes(draft);
  if (parsed.ok) return null;
  return parsed.reason === 'limit' ? 'limit' : 'format';
}

/** Пользовательское сообщение об ошибке для невалидного ввода времени, даты или комментария (#1374, #1967). */
export function timeEntryErrorMessage(
  draft: TimeEntryDraft,
  now: Date = new Date(),
  timeZone?: string,
): string | null {
  const err = timeEntryError(draft, now, timeZone);
  if (!err) return null;
  if (err === 'future') return ui.tasks.timeFutureDate;
  if (err === 'comment') return ui.tasks.timeCommentTooLong;
  if (err === 'limit') return ui.tasks.minutesOverLimit;
  return ui.tasks.timeInvalidHoursMinutes;
}
