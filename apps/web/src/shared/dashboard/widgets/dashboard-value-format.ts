import { formatDurationMinutes, type WidgetValueFormat } from '@nodus/contracts';

/** Базовый форматтер обычных числовых показателей BI (без длительностей). */
export const dashboardNumberFormatter = new Intl.NumberFormat('ru-RU', {
  maximumFractionDigits: 1,
});

/**
 * Форматирует значение BI-виджета с учётом семантического формата (#2070):
 * - для `duration_minutes` — «2 ч 18 м» / «45 м» / «2 ч» / «0 м» (без десятичных часов);
 * - для остальных метрик — локализованное число + `unit` при наличии.
 */
export function formatDashboardValue(
  value: number,
  valueFormat?: WidgetValueFormat,
  unit?: string,
): string {
  if (valueFormat === 'duration_minutes') {
    return formatDurationMinutes(value);
  }
  const formatted = dashboardNumberFormatter.format(value);
  const trimmedUnit = unit?.trim();
  return trimmedUnit ? `${formatted} ${trimmedUnit}` : formatted;
}

/**
 * Переводит цель (`targetValue`) из настроек виджета в рабочую шкалу данных:
 * для длительностей пользователь вводит цель в часах (совместимость со старыми виджетами),
 * поэтому для расчёта процента и линии на оси минут она умножается на 60.
 */
export function resolveTargetForFormat(
  targetValue: number | undefined,
  valueFormat?: WidgetValueFormat,
): number | undefined {
  if (targetValue === undefined) return undefined;
  return valueFormat === 'duration_minutes' ? Math.round(targetValue * 60) : targetValue;
}

/** Красивые шаги оси длительности (в минутах): 5м..1000ч без дробных часов. */
const DURATION_AXIS_STEPS = [
  5, 10, 15, 30, 60, 120, 180, 240, 300, 600, 1200, 1800, 3000, 6000, 12000, 30000, 60000,
] as const;

/**
 * Подбирает границы и шаг числовой оси ECharts в минутах так, чтобы деления
 * всегда были кратны удобным интервалам (15 м, 30 м, 1 ч, 2 ч…) и никогда не давали `0,5 ч`.
 */
export function resolveDurationAxisBounds(maxMinutes: number): {
  min: number;
  max: number;
  interval: number;
} {
  const safeMax = Number.isFinite(maxMinutes) && maxMinutes > 0 ? maxMinutes : 0;
  if (safeMax === 0) {
    return { min: 0, max: 60, interval: 60 };
  }
  let step = DURATION_AXIS_STEPS.find((candidate) => Math.ceil(safeMax / candidate) <= 6);
  if (!step) {
    const rawHours = Math.ceil(safeMax / 6 / 60);
    const magnitude = 10 ** Math.floor(Math.log10(Math.max(1, rawHours)));
    step = Math.ceil(rawHours / magnitude) * magnitude * 60;
  }
  return {
    min: 0,
    interval: step,
    max: Math.max(step, Math.ceil(safeMax / step) * step),
  };
}

/** Собирает конфигурацию оси Y ECharts для длительностей в минутах (#2070). */
export function buildDurationYAxis(
  maxMinutes: number,
  axisLabelStyle: Record<string, unknown>,
  borderColor: string,
) {
  const { min, max, interval } = resolveDurationAxisBounds(maxMinutes);
  return {
    type: 'value' as const,
    min,
    max,
    interval,
    splitLine: { lineStyle: { color: borderColor, type: 'dashed' as const } },
    axisLine: { show: false },
    axisTick: { show: false },
    axisLabel: {
      ...axisLabelStyle,
      formatter: (val: number) => formatDurationMinutes(val),
    },
  };
}
