import {
  buildBelarusPresetYear,
  isWorkCalendarDayOff,
  sortWorkCalendarDays,
  type WorkCalendarDay,
} from '@nodus/contracts';

/** Хранилище ежегодных праздников (`MM-DD -> название`) и разовых исключений по годам (MSW-мок, #2061). */
const mockRecurringHolidays = new Map<string, string>(
  buildBelarusPresetYear(2026)
    .filter((d) => d.recurring)
    .map((d) => [d.date.slice(5), d.name ?? '']),
);

const mockYearSpecific = new Map<number, WorkCalendarDay[]>([
  [2025, buildBelarusPresetYear(2025).filter((d) => !d.recurring)],
  [2026, buildBelarusPresetYear(2026).filter((d) => !d.recurring)],
  [2027, buildBelarusPresetYear(2027).filter((d) => !d.recurring)],
]);

/** Собирает полный список исключений на указанный год: ежегодные праздники + конкретные даты/переносы года. */
export function getMockWorkCalendarYearDays(year: number): WorkCalendarDay[] {
  const byDate = new Map<string, WorkCalendarDay>();
  for (const [mmdd, name] of mockRecurringHolidays.entries()) {
    const date = `${year}-${mmdd}`;
    byDate.set(date, {
      date,
      kind: 'holiday',
      name: name || null,
      recurring: true,
      transferDate: null,
      shortenedMinutes: null,
    });
  }
  for (const day of mockYearSpecific.get(year) ?? []) {
    byDate.set(day.date, day);
  }
  return sortWorkCalendarDays([...byDate.values()]);
}

/** Сохраняет исключения указанного года (и общий набор ежегодных праздников) в мок-хранилище. */
export function replaceMockWorkCalendarYear(
  year: number,
  days: readonly WorkCalendarDay[],
): WorkCalendarDay[] {
  const normalized = sortWorkCalendarDays(days);
  mockRecurringHolidays.clear();
  const specific: WorkCalendarDay[] = [];
  for (const day of normalized) {
    if (day.recurring && day.kind === 'holiday' && !day.transferDate) {
      mockRecurringHolidays.set(day.date.slice(5), day.name ?? '');
    } else {
      specific.push(day);
    }
  }
  mockYearSpecific.set(year, specific);
  return getMockWorkCalendarYearDays(year);
}

/** Проверяет, является ли ISO-дата выходным в текущем мок-календаре (для формулы `ВЫХОДНОЙ`, #2061). */
export function isMockWorkCalendarDayOff(isoDate: string): boolean {
  const year = Number(isoDate.slice(0, 4));
  if (!Number.isInteger(year)) return false;
  const days = getMockWorkCalendarYearDays(year);
  const byDate = new Map(days.map((d) => [d.date, d] as const));
  return isWorkCalendarDayOff(isoDate, byDate);
}

/** Сброс мок-хранилища к исходному состоянию (для unit-тестов). */
export function resetMockWorkCalendar(): void {
  mockRecurringHolidays.clear();
  for (const d of buildBelarusPresetYear(2026).filter((x) => x.recurring)) {
    mockRecurringHolidays.set(d.date.slice(5), d.name ?? '');
  }
  mockYearSpecific.clear();
  mockYearSpecific.set(
    2025,
    buildBelarusPresetYear(2025).filter((d) => !d.recurring),
  );
  mockYearSpecific.set(
    2026,
    buildBelarusPresetYear(2026).filter((d) => !d.recurring),
  );
  mockYearSpecific.set(
    2027,
    buildBelarusPresetYear(2027).filter((d) => !d.recurring),
  );
}
