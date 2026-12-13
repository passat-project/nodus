import { periodOf, type TimelineScale } from '../../../shared/ui/timeline/timeline-scale.js';

/** Вид графика, который живёт в адресе: его можно переслать и вернуть по F5. */
export interface AbsenceViewState {
  scale: TimelineScale;
  /** Опорная дата периода (`YYYY-MM-DD`); по умолчанию — сегодня. */
  anchor: string;
  /** Режим «График отпусков»: год, только трудовые отпуска, счётчик дней. */
  plan: boolean;
}

const SCALES: readonly TimelineScale[] = ['day', 'week', 'month', 'year'];
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_DATE.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

/** Вид из параметров адреса; мусор в параметрах — значения по умолчанию. */
export function parseAbsenceView(search: Record<string, unknown>, today: string): AbsenceViewState {
  const plan = search.plan === '1' || search.plan === 1 || search.plan === true;
  const scale = SCALES.find((item) => item === search.scale) ?? (plan ? 'year' : 'month');
  // Роутер разбирает `2026-12-01` как строку, но голый год стал бы числом.
  const date = typeof search.date === 'number' ? String(search.date) : search.date;
  return { scale, anchor: validDate(date) ? date : today, plan };
}

/**
 * Параметры адреса после смены вида: значения по умолчанию в адрес не
 * пишутся (месяц, сегодняшний период, обычный режим), остальные параметры
 * раздела (`view`, открытые карточки `cards`) сохраняются.
 */
export function absenceViewSearch(
  prev: Record<string, unknown>,
  next: AbsenceViewState,
  today: string,
): Record<string, unknown> {
  const rest = { ...prev };
  delete rest.scale;
  delete rest.date;
  delete rest.plan;
  const defaultScale: TimelineScale = next.plan ? 'year' : 'month';
  const current = periodOf(next.scale, today);
  const inCurrentPeriod = next.anchor >= current.from && next.anchor <= current.to;
  return {
    ...rest,
    ...(next.scale !== defaultScale ? { scale: next.scale } : {}),
    ...(inCurrentPeriod ? {} : { date: periodOf(next.scale, next.anchor).from }),
    ...(next.plan ? { plan: '1' } : {}),
  };
}
