import type { BirthdayEntry } from '@nodus/contracts';

import { companyDate, companyTimeZone } from '../../core/time/company-time.js';

/** Строка справочника, достаточная для выбора дней рождения. */
export interface BirthdayUserRow {
  id: string;
  displayName: string;
  avatarUrl: string | null;
  birthDate: Date;
}

/**
 * Ближайшие дни рождения (чистая функция, #100): годовщина month/day в окне
 * [сегодня; сегодня+окно], «сегодня» — флаг; сортировка по близости, лимит.
 * «Сегодня» — по поясу компании (#55), а не по часам сервера: в 00:30 Минска
 * UTC ещё вчера, и именинник дня выпадал из «сегодня» на весь рабочий день.
 * 29 февраля в невисокосный год естественно съезжает на 1 марта
 * (переполнение Date) — человек из списка не теряется.
 */
export function pickUpcomingBirthdays(
  users: BirthdayUserRow[],
  today = new Date(),
  windowDays = 14,
  limit = 8,
  timeZone: string = companyTimeZone(),
): BirthdayEntry[] {
  const todayIso = companyDate(today, timeZone);
  const ty = Number(todayIso.slice(0, 4));
  const tIndex = Date.UTC(ty, Number(todayIso.slice(5, 7)) - 1, Number(todayIso.slice(8, 10)));
  const entries: Array<{ entry: BirthdayEntry; daysUntil: number }> = [];
  for (const u of users) {
    const bm = u.birthDate.getUTCMonth();
    const bd = u.birthDate.getUTCDate();
    let anniversary = new Date(Date.UTC(ty, bm, bd));
    if (Number.isNaN(anniversary.getTime())) continue;
    if (anniversary.getTime() < tIndex) {
      anniversary = new Date(Date.UTC(ty + 1, bm, bd));
    }
    const daysUntil = Math.round((anniversary.getTime() - tIndex) / 86_400_000);
    if (daysUntil > windowDays) continue;
    entries.push({
      daysUntil,
      entry: {
        user: { id: u.id, displayName: u.displayName, avatarUrl: u.avatarUrl },
        // Годовщина, не дата рождения: год рождения не покидает сервер (#342).
        date: anniversary.toISOString().slice(0, 10),
        isToday: daysUntil === 0,
      },
    });
  }
  return entries
    .sort(
      (a, b) =>
        a.daysUntil - b.daysUntil ||
        a.entry.user.displayName.localeCompare(b.entry.user.displayName),
    )
    .slice(0, limit)
    .map((e) => e.entry);
}
