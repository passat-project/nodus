import type { NotificationSettings } from '@nodus/contracts';

import { companyMinutes, companyTimeZone } from '../../core/time/company-time.js';

/** Часы:минуты из HH:MM; невалидное — null (настройка читается как «нет окна»). */
function minutesOfDay(value: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * Окно «Не беспокоить» (#1142): серверная тишина — тост/попап не уходит,
 * строка журнала остаётся. Границы — как у клиентского `inDndWindow`
 * (`start <= end` — дневное окно; иначе ночное через полночь). Срочное
 * (`urgent`) пробивает DND — решает вызывающий (`shouldDeliver`).
 * Время — по поясу компании (`COMPANY_TIMEZONE`), не по UTC сервера.
 */
export function isDndActive(
  settings: Pick<NotificationSettings, 'dndEnabled' | 'dndStart' | 'dndEnd'>,
  at: Date = new Date(),
  timeZone: string = companyTimeZone(),
): boolean {
  if (!settings.dndEnabled) return false;
  const start = minutesOfDay(settings.dndStart);
  const end = minutesOfDay(settings.dndEnd);
  if (start === null || end === null) return false;
  const now = companyMinutes(at, timeZone);
  return start <= end ? now >= start && now < end : now >= start || now < end;
}
