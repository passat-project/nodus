import type {
  CreateListExportBody,
  FilterGroup,
  ListExportColumn,
  ListGroup,
  ListSort,
  ListTotal,
  ListViewColumn,
  SavedView,
  SavedViewTaskScope,
  TaskListMode,
  TaskStageWithCount,
} from '@nodus/contracts';
import { BUILTIN_TASK_RECENT_14D_TREE, filterTreeTargetsOtherActors } from '@nodus/contracts';

import { listFieldOfColumn } from '../../../shared/views/list-ext/list-ext-query.js';
import type { FilterFieldDef, FilterState } from '../../../shared/views/list-filters.js';
import type {
  FilterColumnsBridge,
  FilterExtBridge,
} from '../../../shared/views/use-filter-workspace.js';
import {
  createViewStoreColumnsBridge,
  type ColumnDefLike,
} from '../../../shared/views/view-store-columns-bridge.js';
import { useViewStore } from '../../../shared/views/view-store.js';
import { resolveAllTypesStagesParams } from './task-type-filter.js';

/** Агрегирует счётчики стадий всех типов для кнопки выбора типа задач «Все типы ▾» (#1689). */
export function aggregateTaskStageCounts(stages: readonly TaskStageWithCount[] | undefined): {
  countsByType: Record<string, number> | undefined;
  totalTypesCount: number | undefined;
} {
  if (!stages) return { countsByType: undefined, totalTypesCount: undefined };
  const byType: Record<string, number> = {};
  let total = 0;
  for (const stage of stages) {
    total += stage.count;
    if (stage.typeId) byType[stage.typeId] = (byType[stage.typeId] ?? 0) + stage.count;
  }
  return { countsByType: byType, totalTypesCount: total };
}

/**
 * Создаёт мост синхронизации видимых полей (`columnsBridge`) для журнала задач (#1925):
 * в канбане — поля карточек, в списке — объединённый реестр колонок с приоритетом
 * активного режима (`useExtTable ? flatFields : taskListFields`, чтобы `defaultVisible`
 * совпадал с текущей таблицей), с сохранением `VIEW_UI_FIELD_KEYS`.
 */
export function buildTaskJournalColumnsBridge(
  view: 'list' | 'kanban',
  viewKey: string,
  cardFields: readonly ColumnDefLike[],
  flatFields: readonly ColumnDefLike[],
  taskListFields: readonly ColumnDefLike[],
  useExtTable = false,
): FilterColumnsBridge {
  if (view === 'kanban') {
    return createViewStoreColumnsBridge(viewKey, 'task', cardFields, undefined, {
      allowUiFields: true,
    });
  }
  const primary = useExtTable ? flatFields : taskListFields;
  const secondary = useExtTable ? taskListFields : flatFields;
  const seen = new Set<string>();
  const all = [...primary, ...secondary].filter((f) => {
    if (seen.has(f.id)) return false;
    seen.add(f.id);
    return true;
  });
  return createViewStoreColumnsBridge(viewKey, 'task', all, undefined, {
    allowUiFields: true,
  });
}

/** Создаёт мост расширенных параметров (`sort`/`group`/`totals`) для списочного журнала задач (#1925). */
export function buildTaskJournalExtBridge(
  view: 'list' | 'kanban',
  viewKey: string,
  flatFields: readonly { id: string; defaultVisible?: boolean }[],
  ext: {
    sort: ListSort[];
    group?: ListGroup;
    totals: ListTotal[];
    applyViewExt: (view: SavedView) => void;
    reset: () => void;
  },
): FilterExtBridge | undefined {
  if (view !== 'list') return undefined;
  return {
    applyViewExt: ext.applyViewExt,
    resetExt: ext.reset,
    getExtSnapshot: () => ({
      sort: ext.sort,
      group: ext.group,
      totals: ext.totals,
      columns: visibleTaskExportColumnsOf(viewKey, flatFields) as ListViewColumn[],
    }),
  };
}

/**
 * Скрывает поле «Тип задачи» из поповера фильтров, когда тип уже зафиксирован
 * верхним селектом (per-type `viewKey`, #1925), чтобы не допустить противоречивого отбора.
 */
export function hideTypeDefWhenScoped<T>(
  defs: FilterFieldDef<T>[],
  selectedTypeId: string | undefined,
): FilterFieldDef<T>[] {
  if (!selectedTypeId) return defs;
  return defs.map((d) => (d.id === 'type' ? { ...d, hidden: true } : d));
}

/** Расширяет набор полей, исключённых из серверного `filterTree`, ключом `'type'` при per-type `viewKey` (#1925). */
export function excludeTaskTypeFromServerTree(
  base: ReadonlySet<string>,
  selectedTypeId: string | undefined,
): ReadonlySet<string> {
  if (!selectedTypeId) return base;
  const next = new Set(base);
  next.add('type');
  return next;
}

/**
 * Колонки CSV-выгрузки: реально видимые в `useViewStore` серверные поля реестра
 * в текущем порядке пользователя (#1925). При отсутствии серверных колонок
 * возвращается минимальный безопасный набор `[{ field: 'title' }]`.
 */
export function visibleTaskExportColumnsOf(
  viewKey: string,
  fields: readonly { id: string; defaultVisible?: boolean }[],
): ListExportColumn[] {
  const prefs = useViewStore.getState().views[viewKey] ?? {};
  const ordered = fields
    .map((f, idx) => ({
      id: f.id,
      visible: prefs[f.id]?.visible ?? f.defaultVisible ?? true,
      order: prefs[f.id]?.order ?? idx,
    }))
    .sort((a, b) => a.order - b.order);
  const cols: ListExportColumn[] = ordered.flatMap((field) => {
    if (!field.visible) return [];
    const listField = listFieldOfColumn(field.id, 'task');
    return listField === null ? [] : [{ field: listField as ListExportColumn['field'] }];
  });
  return cols.length > 0 ? cols : [{ field: 'title' }];
}

/** Собирает тело запроса CSV-экспорта для журнала задач с учётом выбранного типа и поиска (#1925, #1970). */
export function buildTaskExportBody(params: {
  viewKey: string;
  selectedTypeId: string | undefined;
  filterTree: FilterGroup | null;
  viewId: string | undefined;
  search?: string;
  sort: ListSort[];
  fields: readonly { id: string; defaultVisible?: boolean }[];
}): CreateListExportBody {
  const trimmedSearch = params.search?.trim();
  return {
    entity: 'task',
    scope: params.selectedTypeId
      ? { kind: 'type_default', typeId: params.selectedTypeId }
      : { kind: 'journal', viewKey: params.viewKey },
    filter: [],
    ...(params.filterTree ? { filterTree: params.filterTree } : {}),
    ...(params.viewId ? { viewId: params.viewId } : {}),
    ...(trimmedSearch ? { search: trimmedSearch.slice(0, 128) } : {}),
    sort: params.sort,
    columns: visibleTaskExportColumnsOf(params.viewKey, params.fields),
  };
}

/**
 * Вычисляет параметры запроса счётчиков всех типов (`allTypeStages`): при активном
 * per-type `selectedTypeId` не пробрасывает per-type фильтры (иначе чужие типы
 * дадут 0 задач и исчезнут из выпадающего списка `TaskTypePicker`, #1925).
 */
export function resolveJournalAllTypesStagesParams(params: {
  selectedTypeId: string | undefined;
  filterTree: FilterGroup | null;
  viewId: string | undefined;
  closedSliceDays: number | null;
  filterTypeId: string | undefined;
  hasComplexTree: boolean;
}) {
  if (params.selectedTypeId) {
    return {
      filterTree: BUILTIN_TASK_RECENT_14D_TREE,
      viewId: undefined,
      recentClosedDays: undefined,
    };
  }
  return resolveAllTypesStagesParams({
    filterTree: params.filterTree,
    viewId: params.viewId,
    closedSliceDays: params.closedSliceDays,
    filterTypeId: params.filterTypeId,
    hasComplexTree: params.hasComplexTree,
  });
}

/** Строит стабильную сигнатуру текущего фильтра для привязки ручного охвата в шапке (#1962). */
export function buildFilterScopeSig(
  activeViewId: string | null,
  activeViewTaskScope: SavedViewTaskScope | undefined,
  tree: FilterGroup | null | undefined,
): string {
  return `${activeViewId ?? ''}|${activeViewTaskScope ?? ''}|${JSON.stringify(tree ?? null)}`;
}

/**
 * Определяет эффективный серверный режим списка задач с учётом чипа `scope`,
 * сохранённого `taskScope` вида, авто-расширения при выборе других сотрудников
 * и ручного переопределения в `TaskModeSwitch` (#438, #1416, #1511, #1962).
 */
export function resolveJournalEffectiveMode(
  scope: FilterState['scope'],
  baseMode: TaskListMode,
  opts?: {
    role?: string;
    activeViewTaskScope?: SavedViewTaskScope;
    fullTree?: FilterGroup | null;
    currentUserId?: string | null;
    manualModeOverride?: 'all_mine' | 'all' | null;
  },
): TaskListMode {
  if (scope === 'all') return 'all';
  if (scope === 'my_actions') return 'my_actions';
  if (scope === 'my_unread') return 'my_unread';
  if (scope === 'my_overdue') return 'my_overdue';
  if (opts?.manualModeOverride) return opts.manualModeOverride;
  if (opts?.role) return 'all_mine';
  if (opts?.activeViewTaskScope === 'all') return 'all';
  if (opts?.activeViewTaskScope === 'mine') return 'all_mine';
  if (filterTreeTargetsOtherActors(opts?.fullTree, opts?.currentUserId)) return 'all';
  return baseMode;
}

/** Извлекает мобильную роль из `toolbar.filters.role` или возвращает десктопную роль (#1283). */
export function resolveJournalRole(
  isMobile: boolean,
  desktopRole: 'assignee' | 'creator' | 'coexecutor' | 'observer' | undefined,
  filterRole: FilterState['role'],
): 'assignee' | 'creator' | 'coexecutor' | 'observer' | undefined {
  if (!isMobile) return desktopRole;
  return filterRole === 'creator' ||
    filterRole === 'assignee' ||
    filterRole === 'coexecutor' ||
    filterRole === 'observer'
    ? filterRole
    : undefined;
}

/** Собирает следующее состояние фильтров для быстрых кнопок «Требует внимания» / «Просрочено» (#1689, #2028). */
export function buildQueueToggleFilters(
  current: FilterState,
  target: 'my_actions' | 'my_unread' | 'my_overdue',
): FilterState {
  const next: FilterState = { ...current, scope: target };
  delete next.overdue;
  delete next.type;
  if (target === 'my_overdue' || target === 'my_unread') delete next.role;
  return next;
}
