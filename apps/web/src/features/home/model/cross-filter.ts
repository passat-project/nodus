import {
  DASHBOARD_METRIC_CATALOG,
  type DashboardCrossFilters,
  type DashboardFilterDimension,
  type DashboardMetric,
  type DashboardWidget,
} from '@nodus/contracts';

/** Активный кросс-фильтр полотна (Power BI click-to-filter, #1201). */
export interface ActiveCrossFilter {
  readonly dimension: DashboardFilterDimension;
  readonly value: string;
  readonly label: string;
  readonly sourceWidgetId: string;
}

/** Возвращает кликабельное измерение кросс-фильтрации для метрики (если поддерживается). */
export function getMetricFilterDimension(
  metric: DashboardMetric,
): DashboardFilterDimension | undefined {
  return DASHBOARD_METRIC_CATALOG.find((item) => item.metric === metric)?.filterDimension;
}

/**
 * Переключает набор активных кросс-фильтров по модели Power BI:
 * - обычный клик (`multiSelect = false`): выбирает один фильтр или снимает его при повторном клике;
 * - клик с зажатым `Ctrl` / `Cmd` (`multiSelect = true`): добавляет фильтр нового измерения,
 *   заменяет значение того же измерения или снимает уже выбранное значение.
 */
export function toggleCrossFilters(
  current: readonly ActiveCrossFilter[],
  next: ActiveCrossFilter,
  multiSelect: boolean,
): ActiveCrossFilter[] {
  const exactMatch = current.some(
    (item) => item.dimension === next.dimension && item.value === next.value,
  );
  if (!multiSelect) {
    return exactMatch && current.length === 1 ? [] : [next];
  }
  if (exactMatch) {
    return current.filter(
      (item) => !(item.dimension === next.dimension && item.value === next.value),
    );
  }
  // Для одного измерения держим одно активное значение, остальные измерения сохраняем.
  return [...current.filter((item) => item.dimension !== next.dimension), next];
}

/** Удаляет фильтр указанного измерения из активного набора. */
export function removeCrossFilter(
  current: readonly ActiveCrossFilter[],
  dimension: DashboardFilterDimension,
): ActiveCrossFilter[] {
  return current.filter((item) => item.dimension !== dimension);
}

/** Возвращает активное значение фильтра для указанного измерения (если выбрано). */
export function findActiveFilterValue(
  filters: readonly ActiveCrossFilter[],
  dimension: DashboardFilterDimension | undefined,
): string | null {
  if (!dimension) return null;
  return filters.find((item) => item.dimension === dimension)?.value ?? null;
}

/**
 * Собирает объект `filters` для `POST /home/widgets/query` конкретного виджета.
 * Как в Power BI, виджет НЕ фильтрует сам себя по фильтру, источником которого он
 * является (`sourceWidgetId === widget.id`), но учитывает все остальные активные фильтры.
 */
export function resolveWidgetFilters(
  widget: DashboardWidget,
  crossFilters: readonly ActiveCrossFilter[],
): DashboardCrossFilters | undefined {
  if (crossFilters.length === 0) return undefined;
  if (widget.kind !== 'kpi' && widget.kind !== 'chart' && widget.kind !== 'leaderboard') {
    return undefined;
  }
  const result: Record<string, string> = {};
  for (const filter of crossFilters) {
    if (filter.sourceWidgetId === widget.id) continue;
    result[filter.dimension] = filter.value;
  }
  return Object.keys(result).length > 0 ? (result as DashboardCrossFilters) : undefined;
}
