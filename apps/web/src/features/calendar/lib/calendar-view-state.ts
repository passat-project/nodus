import type { TimelineScale } from '../../../shared/ui/timeline/timeline-scale.js';

/** Доступные режимы отображения календаря ресурсов. */
export type ResourceViewScale = TimelineScale | 'list';

/** Быстрый пресет фильтрации бронирований. */
export type ResourcePreset = 'all' | 'my_bookings' | 'my_trips';

/** Состояние экрана `Календарь → Ресурсы`, синхронизированное с URL (`?scale=&date=&type=`). */
export interface ResourcesViewState {
  scale: ResourceViewScale;
  anchor: string;
  typeId: string | null;
  preset: ResourcePreset;
}

const VALID_SCALES: readonly ResourceViewScale[] = ['day', 'week', 'month', 'year', 'list'];
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Проверяет корректность календарной даты `YYYY-MM-DD`. */
export function isValidIsoDay(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_DAY.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

/** Разбирает параметры адреса для экрана `Календарь → Ресурсы`. */
export function parseResourcesView(
  search: Record<string, unknown>,
  today: string,
  defaultScale: ResourceViewScale = 'day',
): ResourcesViewState {
  const scale = VALID_SCALES.find((s) => s === search.scale) ?? defaultScale;
  const rawDate = typeof search.date === 'number' ? String(search.date) : search.date;
  const anchor = isValidIsoDay(rawDate) ? rawDate : today;
  const typeId = typeof search.type === 'string' && search.type.length > 0 ? search.type : null;
  const preset: ResourcePreset =
    search.preset === 'my_bookings' || search.preset === 'my_trips' ? search.preset : 'all';
  return { scale, anchor, typeId, preset };
}

/** Собирает search-параметры адреса без мусора (дефолты опускаются относительно `defaultScale`). */
export function resourcesViewSearch(
  prev: Record<string, unknown>,
  next: ResourcesViewState,
  today: string,
  defaultScale: ResourceViewScale = 'day',
): Record<string, unknown> {
  return {
    ...prev,
    scale: next.scale === defaultScale ? undefined : next.scale,
    date: next.anchor === today ? undefined : next.anchor,
    type: next.typeId ?? undefined,
    preset: next.preset === 'all' ? undefined : next.preset,
  };
}
