import { ui, type AbsenceState, type AbsenceType } from '@nodus/contracts';

/** Что нужно знать о периоде, чтобы назвать его словами. */
export interface AbsencePeriodLike {
  type: AbsenceType;
  startDate: string;
  endDate: string | null;
  state: AbsenceState;
}

const yearOf = (date: string): number => Number(date.slice(0, 4));
const monthKey = (date: string): string => date.slice(0, 7);

/** «24 декабря» по календарной дате `YYYY-MM-DD` (без сдвига поясом). */
function dayMonth(date: string): string {
  return new Date(`${date}T00:00:00.000Z`).toLocaleDateString('ru-RU', {
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  });
}

/** «24 декабря»; год дописывается, когда он не совпадает с текущим. */
export function formatAbsenceDay(date: string, today: string): string {
  const text = dayMonth(date);
  return yearOf(date) === yearOf(today) ? text : `${text} ${yearOf(date)}`;
}

/** Начало и конец периода так, чтобы месяц и год не повторялись дважды:
 *  «10» + «24 декабря», «28 ноября» + «10 декабря», «28 декабря 2026» +
 *  «10 января 2027». */
function rangeParts(startDate: string, endDate: string, today: string): [string, string] {
  const to = formatAbsenceDay(endDate, today);
  if (monthKey(startDate) === monthKey(endDate))
    return [String(Number(startDate.slice(8, 10))), to];
  if (yearOf(startDate) === yearOf(endDate)) return [dayMonth(startDate), to];
  return [`${dayMonth(startDate)} ${yearOf(startDate)}`, `${dayMonth(endDate)} ${yearOf(endDate)}`];
}

/** Период без слов: «10–24 декабря», «28 ноября – 10 декабря», «12 декабря»;
 *  открытый — «с 8 декабря». Для полос графика и подписей. */
export function formatAbsencePeriod(
  startDate: string,
  endDate: string | null,
  today: string,
): string {
  if (endDate === null) return ui.absences.periodFrom(formatAbsenceDay(startDate, today));
  if (startDate === endDate) return formatAbsenceDay(startDate, today);
  const [from, to] = rangeParts(startDate, endDate, today);
  return monthKey(startDate) === monthKey(endDate) ? `${from}–${to}` : `${from} – ${to}`;
}

/** «Отпуск с 10 по 24 декабря» / «В отпуске с 10 по 24 декабря». */
function describe(label: string, period: AbsencePeriodLike, today: string): string {
  if (period.endDate === null) {
    return ui.absences.since(label, formatAbsenceDay(period.startDate, today));
  }
  if (period.startDate === period.endDate) {
    return period.startDate === today
      ? ui.absences.todayOnly(label)
      : ui.absences.onDay(label, formatAbsenceDay(period.startDate, today));
  }
  const [from, to] = rangeParts(period.startDate, period.endDate, today);
  return ui.absences.range(label, from, to);
}

/**
 * Короткий статус для значков и строк выбора: тому, кто решает, писать ли
 * человеку и ставить ли ему задачу, важно одно — когда он вернётся.
 * «В отпуске по 24 декабря», «На больничном с 8 декабря», «В отгуле сегодня»;
 * предстоящее — «Отпуск с 10 по 24 декабря».
 */
export function absenceStatusText(period: AbsencePeriodLike, today: string): string {
  if (period.state === 'upcoming') {
    return describe(ui.absences.upcoming[period.type], period, today);
  }
  const phrase = ui.absences.phrases[period.type];
  if (period.endDate === null) {
    return ui.absences.since(phrase, formatAbsenceDay(period.startDate, today));
  }
  if (period.endDate === today) return ui.absences.todayOnly(phrase);
  return ui.absences.until(phrase, formatAbsenceDay(period.endDate, today));
}

/** «2 дек» — день и короткий месяц (год — только если он не текущий). */
function dayMonthShort(date: string, today: string): string {
  const text = new Date(`${date}T00:00:00.000Z`)
    .toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', timeZone: 'UTC' })
    .replace('.', '');
  return yearOf(date) === yearOf(today) ? text : `${text} ${yearOf(date)}`;
}

/**
 * Самая короткая форма статуса — для строк выбора, где рядом уже стоит
 * значок причины: «по 2 дек» (вернётся), «с 27 ноя» (дата возврата
 * неизвестна), «сегодня» (последний день). Предстоящее — «с 1 дек».
 */
export function absenceStatusCompactText(period: AbsencePeriodLike, today: string): string {
  if (period.state === 'upcoming' || period.endDate === null) {
    return ui.absences.compactSince(dayMonthShort(period.startDate, today));
  }
  if (period.endDate === today) return ui.absences.compactToday;
  return ui.absences.compactUntil(dayMonthShort(period.endDate, today));
}

/** Полный статус для карточки сотрудника: «В отпуске с 10 по 24 декабря». */
export function absenceStatusFullText(period: AbsencePeriodLike, today: string): string {
  const label =
    period.state === 'upcoming'
      ? ui.absences.upcoming[period.type]
      : ui.absences.phrases[period.type];
  return describe(label, period, today);
}
