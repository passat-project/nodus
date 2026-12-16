import {
  DASHBOARD_METRIC_CATALOG,
  type DashboardCrossFilters,
  type DashboardFilterDimension,
  type DashboardMetric,
  type DashboardWidget,
} from '@nodus/contracts';

/** Активный кросс-фильтр полотна (Power BI click-to-filter, #1201, #1466). */
export interface ActiveCrossFilter {
  readonly dimension: DashboardFilterDimension;
  readonly value: string;
  readonly label: string;
  readonly sourceWidgetId: string;
}

/** Возвращает кликабельное измерение кросс-фильтрации для готовой метрики. */
export function getMetricFilterDimension(
  metric: DashboardMetric,
): DashboardFilterDimension | undefined {
  return DASHBOARD_METRIC_CATALOG.find((item) => item.metric === metric)?.filterDimension;
}

/** Сопоставляет поле `groupBy` конструктора BI-запросов с измерением кросс-фильтрации. */
export function getBuilderGroupFilterDimension(
  field: string | undefined,
): DashboardFilterDimension | undefined {
  switch (field) {
    case 'portfolioId':
      return 'portfolioId';
    case 'projectId':
      return 'projectId';
    case 'projectStatus':
      return 'projectStatus';
    case 'projectTypeId':
      return 'projectTypeId';
    case 'status':
      return 'taskStatus';
    case 'priority':
      return 'taskPriority';
    case 'typeId':
      return 'taskTypeId';
    case 'userId':
    case 'assigneeId':
    case 'assignee':
    case 'creator':
      return 'userId';
    case 'departmentId':
    case 'creatorDepartment':
      return 'departmentId';
    case 'direction':
      return 'letterDirection';
    case 'stageId':
      return 'letterStageId';
    case 'absenceType':
      return 'absenceType';
    default:
      return undefined;
  }
}

/** Строго-UUID измерения кросс-фильтра: пустой/скрытый сентинел не может отправляться в API (`z.uuid()`). */
const STRICT_UUID_DIMENSIONS = new Set<DashboardFilterDimension>([
  'userId',
  'projectId',
  'taskTypeId',
  'projectTypeId',
  'letterStageId',
]);

/**
 * Нормализует значение кросс-фильтра перед отправкой в `POST .../widgets/query` (#1616):
 * - `'__hidden_project__'` — скрытый секретный проект, не кликается как фильтр (`null`);
 * - `'__empty__'` — преобразуется в `'no-department'` / `'no-portfolio'` или пропускается для строго-UUID полей.
 */
export function normalizeCrossFilterValue(
  dimension: DashboardFilterDimension,
  value: string,
): string | null {
  if (!value || value === '__hidden_project__') return null;
  if (value === '__empty__') {
    if (dimension === 'departmentId') return 'no-department';
    if (dimension === 'portfolioId') return 'no-portfolio';
    if (STRICT_UUID_DIMENSIONS.has(dimension)) return null;
  }
  return value;
}

/**
 * Переключает набор активных кросс-фильтров по модели Power BI:
 * - обычный клик (`multiSelect = false`): выбирает один фильтр или снимает его повторным кликом;
 * - клик с `Ctrl` / `Cmd` (`multiSelect = true`): добавляет/меняет измерение или снимает его.
 */
export function toggleCrossFilters(
  current: readonly ActiveCrossFilter[],
  next: ActiveCrossFilter,
  multiSelect: boolean,
): ActiveCrossFilter[] {
  const normalized = normalizeCrossFilterValue(next.dimension, next.value);
  if (normalized === null) return [...current];
  const normalizedNext: ActiveCrossFilter =
    normalized === next.value ? next : { ...next, value: normalized };
  const exactMatch = current.some(
    (item) => item.dimension === normalizedNext.dimension && item.value === normalizedNext.value,
  );
  if (!multiSelect) {
    return exactMatch && current.length === 1 ? [] : [normalizedNext];
  }
  if (exactMatch) {
    return current.filter(
      (item) =>
        !(item.dimension === normalizedNext.dimension && item.value === normalizedNext.value),
    );
  }
  return [...current.filter((item) => item.dimension !== normalizedNext.dimension), normalizedNext];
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
 * Собирает объединённый объект `filters` для BI-запроса виджета:
 * базовые глобальные фильтры шапки + активные кросс-фильтры других виджетов
 * (виджет не фильтрует сам себя по `sourceWidgetId === widget.id`).
 */
export function resolveWidgetFilters(
  widget: DashboardWidget,
  crossFilters: readonly ActiveCrossFilter[],
  globalFilterValues?: DashboardCrossFilters,
): DashboardCrossFilters | undefined {
  if (
    widget.kind !== 'kpi' &&
    widget.kind !== 'chart' &&
    widget.kind !== 'leaderboard' &&
    widget.kind !== 'pivot' &&
    widget.kind !== 'table'
  ) {
    return undefined;
  }
  const result: Record<string, unknown> = {};
  if (globalFilterValues) {
    for (const [key, val] of Object.entries(globalFilterValues)) {
      if (val !== undefined && val !== '') result[key] = val;
    }
  }
  for (const filter of crossFilters) {
    if (filter.sourceWidgetId === widget.id) continue;
    if (filter.dimension === 'customField') continue;
    const normalized = normalizeCrossFilterValue(filter.dimension, filter.value);
    if (normalized === null) continue;
    result[filter.dimension] = normalized;
  }
  return Object.keys(result).length > 0 ? (result as DashboardCrossFilters) : undefined;
}
