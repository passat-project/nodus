import {
  DEFAULT_CALENDAR_TIMEZONE,
  ErrorCode,
  Permission,
  expandRecurrence,
  ui,
  type AuthUser,
  type MeetingInterval,
  type RecurrenceRule,
} from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { parsePublicUrl } from '../../../core/mail/core-mail.config.js';
import { hasCalendarManageAll } from '../calendar-access.service.js';
import type { ResolvedOccurrence } from './meeting-occurrence.helper.js';

/** Проверяет право публикации/редактирования «События компании». */
export function assertCompanyEventAccess(user: AuthUser, isCompanyEvent: boolean): void {
  if (!isCompanyEvent) return;
  const allowed =
    hasCalendarManageAll(user) || user.permissions.includes(Permission.CALENDAR_COMPANY_EVENTS);
  if (!allowed) {
    throw new DomainException(
      ErrorCode.CALENDAR_COMPANY_EVENT_FORBIDDEN,
      ui.calendar.meetings.companyEvent,
    );
  }
}

/** Разворачивает вхождения для материализации броней ресурсов (горизонт 180 дней / ≤ 100 шт.). */
export function expandBookingHorizon(
  startsAt: string,
  endsAt: string,
  recurrence: RecurrenceRule | null,
  timezone = DEFAULT_CALENDAR_TIMEZONE,
): Array<{ occurrenceStart: string; period: MeetingInterval }> {
  if (!recurrence) {
    return [{ occurrenceStart: startsAt, period: { startsAt, endsAt } }];
  }
  const durationMinutes = Math.max(
    1,
    Math.round((Date.parse(endsAt) - Date.parse(startsAt)) / 60_000),
  );
  const { occurrences } = expandRecurrence({
    startsAt,
    durationMinutes,
    rule: recurrence,
    timezone,
  });
  return occurrences.map((period) => ({ occurrenceStart: period.startsAt, period }));
}

/** Создаёт ошибку сериализации `40001` для чистого повтора `TransactionRunner.runRetryable` (Р3 шаг 4). */
export function serializationRetryError(): Error & { code: string } {
  return Object.assign(
    new Error('Набор ресурсов встречи изменился конкурентно, повтор транзакции'),
    {
      code: '40001',
    },
  );
}

/** Проверяет, что все идентификаторы из `actual` присутствовали в заблокированном `locked` наборе. */
export function hasNewUnlockedId(locked: ReadonlySet<string>, actual: readonly string[]): boolean {
  return actual.some((id) => !locked.has(id));
}

/** Сравнивает два правила повторения на смысловое совпадение. */
export function sameRecurrenceRule(a: RecurrenceRule | null, b: RecurrenceRule | null): boolean {
  const key = (rule: RecurrenceRule | null) =>
    rule
      ? [
          rule.frequency,
          rule.interval,
          rule.until ?? '',
          rule.count ?? '',
          (rule.byWeekday ?? []).join(','),
        ].join('|')
      : '';
  return key(a) === key(b);
}

/** Короткий форматтер даты в Минске для первого сообщения общего чата встречи (текущий год). */
const shortDayFmt = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'short',
  timeZone: 'Europe/Minsk',
});
/** Форматтер полной даты «ДД.ММ.ГГГГ» в Минске, когда встреча приходится на другой год (#2078). */
const fullDayFmt = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  timeZone: 'Europe/Minsk',
});
const yearFmt = new Intl.DateTimeFormat('en-CA', {
  year: 'numeric',
  timeZone: 'Europe/Minsk',
});
const timeFmt = new Intl.DateTimeFormat('ru-RU', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'Europe/Minsk',
});

/** Форматирует время встречи для стартового сообщения в общем чате серии. */
export function formatMeetingChatWhen(occ: ResolvedOccurrence, now: Date = new Date()): string {
  const start = new Date(occ.startsAt);
  const end = new Date(occ.endsAt);
  const dayStart =
    yearFmt.format(start) !== yearFmt.format(now)
      ? fullDayFmt.format(start)
      : shortDayFmt.format(start).replace(/\.$/, '');
  if (occ.allDay) return `${dayStart}, ${ui.calendar.meetings.allDay}`;
  return `${dayStart}, ${timeFmt.format(start)}–${timeFmt.format(end)}`;
}

/** Собирает ссылку на конкретное вхождение встречи для стартового сообщения чата. */
export function buildMeetingCardUrl(eventId: string, occurrenceStart: string): string {
  const base = parsePublicUrl(process.env.APP_PUBLIC_URL, process.env.NODE_ENV === 'production');
  const path = `/calendar?cards=meeting:${eventId}&occ=${encodeURIComponent(occurrenceStart)}`;
  return base ? `${base}${path}` : path;
}
