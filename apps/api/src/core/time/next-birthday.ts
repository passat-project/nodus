/** Годовщина не раньше fromDate (день компании). 29 февраля переходит на 1 марта. */
export function nextBirthday(birthDate: Date, fromDate: string): string | null {
  if (!Number.isFinite(birthDate.getTime())) return null;
  const year = Number(fromDate.slice(0, 4));
  const inYear = (y: number) =>
    new Date(Date.UTC(y, birthDate.getUTCMonth(), birthDate.getUTCDate()))
      .toISOString()
      .slice(0, 10);
  const current = inYear(year);
  return current < fromDate ? inYear(year + 1) : current;
}
