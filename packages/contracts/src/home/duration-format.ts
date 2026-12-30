import { z } from 'zod';

import { ui } from '../i18n/ru.js';

/** Семантический формат числового значения BI-виджета и колонок таблиц (#2070). */
export const widgetValueFormatSchema = z.enum(['duration_minutes']);
export type WidgetValueFormat = z.infer<typeof widgetValueFormatSchema>;

/** Разложенная длительность в часах и минутах для стилизованного вывода в UI. */
export interface DurationMinutesParts {
  readonly negative: boolean;
  readonly hours: number;
  readonly minutes: number;
}

/**
 * Раскладывает длительность в минутах на целые часы и остаток минут
 * с округлением до ближайшей минуты (некорректные значения → `0`).
 */
export function splitDurationMinutes(totalMinutes: number): DurationMinutesParts {
  if (!Number.isFinite(totalMinutes)) {
    return { negative: false, hours: 0, minutes: 0 };
  }
  const rounded = Math.round(totalMinutes);
  const negative = rounded < 0;
  const abs = Math.abs(rounded);
  return {
    negative,
    hours: Math.floor(abs / 60),
    minutes: abs % 60,
  };
}

/**
 * Единый формат отображения длительности в Nodus (#2070):
 * - `0` → `«0 м»`
 * - `45` → `«45 м»`
 * - `120` → `«2 ч»`
 * - `138` → `«2 ч 18 м»`
 * - `-75` → `«−1 ч 15 м»`
 */
export function formatDurationMinutes(totalMinutes: number): string {
  const { negative, hours, minutes } = splitDurationMinutes(totalMinutes);
  const sign = negative ? '−' : '';
  const hUnit = ui.tasks.hoursShort;
  const mUnit = ui.tasks.minutesShort;
  if (hours === 0) return `${sign}${minutes} ${mUnit}`;
  if (minutes === 0) return `${sign}${hours} ${hUnit}`;
  return `${sign}${hours} ${hUnit} ${minutes} ${mUnit}`;
}
