/**
 * Быстрые пресеты срока автозакрытия опроса (#1359) и форматирование для
 * `<input type="datetime-local">` в локальном часовом поясе.
 */

export type PollDeadlinePreset = '1h' | 'today18' | 'tomorrow12' | 'custom';

/** ISO → значение `<input type="datetime-local">` в локальном поясе. */
export function toLocalDateTimeInput(iso: string | null): string {
  if (!iso) return '';
  return dateToLocalInput(new Date(iso));
}

/** Date → строка `YYYY-MM-DDTHH:mm` в локальном часовом поясе. */
export function dateToLocalInput(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

/** Вычислить дату автозакрытия по выбранному быстрому пресету. */
export function computePresetDeadline(preset: Exclude<PollDeadlinePreset, 'custom'>): string {
  const now = new Date();
  if (preset === '1h') {
    const next = new Date(now.getTime() + 60 * 60 * 1000);
    next.setSeconds(0, 0);
    return dateToLocalInput(next);
  }
  if (preset === 'today18') {
    const target = new Date(now);
    target.setHours(18, 0, 0, 0);
    // Если 18:00 уже прошло — предлагаем 18:00 следующего дня, чтобы дата была в будущем.
    if (target.getTime() <= now.getTime()) {
      target.setDate(target.getDate() + 1);
    }
    return dateToLocalInput(target);
  }
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(12, 0, 0, 0);
  return dateToLocalInput(tomorrow);
}
