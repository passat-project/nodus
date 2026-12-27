import {
  DASHBOARD_METRIC_CATALOG,
  type BiEntity,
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

/**
 * Сопоставляет поле `groupBy` конструктора BI-запросов с измерением кросс-фильтрации
 * с учётом сущности `entity` (#1919): `status` в `kb_pages`/`letters` не маппится
 * в `taskStatus`, а в `projects` маппится в `projectStatus`.
 */
export function getBuilderGroupFilterDimension(
  field: string | undefined,
  entity?: BiEntity,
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
      if (entity === 'projects') return 'projectStatus';
      if (!entity || entity === 'tasks' || entity === 'time_entries') return 'taskStatus';
      return undefined;
    case 'priority':
      return !entity || entity === 'tasks' ? 'taskPriority' : undefined;
    case 'typeId':
      if (entity === 'projects') return 'projectTypeId';
      if (!entity || entity === 'tasks' || entity === 'time_entries') return 'taskTypeId';
      return undefined;
    case 'userId':
    case 'assigneeId':
    case 'assignee':
    case 'creator':
      return 'userId';
    case 'departmentId':
    case 'creatorDepartment':
      return 'departmentId';
    case 'direction':
      return !entity || entity === 'letters' ? 'letterDirection' : undefined;
    case 'stageId':
      return !entity || entity === 'letters' ? 'letterStageId' : undefined;
    case 'absenceType':
      return !entity || entity === 'absences' ? 'absenceType' : undefined;
    default:
      return undefined;
  }
}

/** Регулярка UUID для клиентской защиты строго-UUID измерений от HTTP 400 (#1919). */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Строго-UUID измерения кросс-фильтра: не-UUID значения не отправляются в API (`z.uuid()`). */
const STRICT_UUID_DIMENSIONS = new Set<DashboardFilterDimension>([
  'userId',
  'projectId',
  'taskTypeId',
  'projectTypeId',
  'letterStageId',
]);

/** Допустимые значения enum-измерений `dashboardCrossFiltersSchema` (защита от HTTP 400). */
const ALLOWED_ENUM_VALUES: Partial<Record<DashboardFilterDimension, ReadonlySet<string>>> = {
  taskStatus: new Set(['backlog', 'active', 'paused', 'done', 'closed']),
  projectStatus: new Set(['active', 'completed', 'archived']),
  taskPriority: new Set(['low', 'normal', 'high', 'urgent']),
  letterDirection: new Set(['incoming', 'outgoing']),
};

/**
 * Нормализует и валидирует значение кросс-фильтра перед отправкой в `POST .../widgets/query` (#1616, #1919):
 * - `'__hidden_project__'` — скрытый секретный проект, не кликается как фильтр (`null`);
 * - `'__empty__'` — преобразуется в `'no-department'` / `'no-portfolio'` или пропускается для строго-UUID полей;
 * - невалидный UUID или несовместимое enum-значение отклоняются (`null`), предотвращая HTTP 400 на соседних виджетах.
 */
export function normalizeCrossFilterValue(
  dimension: DashboardFilterDimension,
  value: string,
): string | null {
  if (!value || value === '__hidden_project__') return null;
  if (value === '__empty__') {
    if (dimension === 'departmentId') return 'no-department';
    if (dimension === 'portfolioId') return 'no-portfolio';
    return null;
  }
  if (dimension === 'departmentId' && value !== 'no-department' && !UUID_RE.test(value)) {
    return null;
  }
  if (dimension === 'portfolioId' && value !== 'no-portfolio' && !UUID_RE.test(value)) {
    return null;
  }
  if (STRICT_UUID_DIMENSIONS.has(dimension) && !UUID_RE.test(value)) {
    return null;
  }
  const allowedEnum = ALLOWED_ENUM_VALUES[dimension];
  if (allowedEnum && !allowedEnum.has(value)) {
    return null;
  }
  return value;
}

/** Проверяет, совместимо ли доменное измерение кросс-фильтра с сущностью целевого виджета (#1919). */
function isDimensionCompatibleWithWidget(
  dimension: DashboardFilterDimension,
  widget: Extract<DashboardWidget, { kind: 'kpi' | 'chart' | 'leaderboard' | 'pivot' | 'table' }>,
): boolean {
  const entity: BiEntity | undefined =
    widget.kind === 'pivot' || widget.kind === 'table'
      ? widget.builderQuery.entity
      : widget.dataMode === 'builder'
        ? widget.builderQuery?.entity
        : undefined;
  const source =
    widget.kind === 'kpi' || widget.kind === 'chart' || widget.kind === 'leaderboard'
      ? widget.source
      : undefined;

  if (dimension === 'taskStatus' || dimension === 'taskPriority' || dimension === 'taskTypeId') {
    return entity ? entity === 'tasks' || entity === 'time_entries' : source === 'tasks';
  }
  if (dimension === 'projectStatus' || dimension === 'projectTypeId') {
    return entity ? entity === 'projects' : source === 'projects';
  }
  if (dimension === 'letterDirection' || dimension === 'letterStageId') {
    return entity ? entity === 'letters' : source === 'correspondence';
  }
  if (dimension === 'absenceType') {
    return entity ? entity === 'absences' : source === 'absences';
  }
  return true;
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
 * базовые глобальные фильтры шапки + совместимые активные кросс-фильтры других виджетов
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
    if (!isDimensionCompatibleWithWidget(filter.dimension, widget)) continue;
    const normalized = normalizeCrossFilterValue(filter.dimension, filter.value);
    if (normalized === null) continue;
    result[filter.dimension] = normalized;
  }
  return Object.keys(result).length > 0 ? (result as DashboardCrossFilters) : undefined;
}
