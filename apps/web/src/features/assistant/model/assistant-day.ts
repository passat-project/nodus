/** Календарный день компании (Europe/Minsk) для дневной границы чата (#1489). */
export const COMPANY_TIME_ZONE = 'Europe/Minsk';

export function companyDayKey(value: string | Date, timeZone = COMPANY_TIME_ZONE): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(value));
}

export function isSameCompanyDay(
  a: string | Date,
  b: string | Date = new Date(),
  timeZone = COMPANY_TIME_ZONE,
): boolean {
  return companyDayKey(a, timeZone) === companyDayKey(b, timeZone);
}
