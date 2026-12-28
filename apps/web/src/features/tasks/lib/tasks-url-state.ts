import {
  BUILTIN_TASK_RECENT_14D_ID,
  utf8ByteLength,
  type FilterGroup,
  type TaskListMode,
} from '@nodus/contracts';

import {
  CLOSED_SLICE_FIELD_ID,
  isFilterTreeWithinUrlLimit,
} from '../../../shared/views/filter-tree-codec.js';
import { resolveBuiltinFilterState } from '../../../shared/views/filter-workspace-helpers.js';
import { isActiveFilter, type FilterState } from '../../../shared/views/list-filters.js';
import type { InitialFilterWorkspaceState } from '../../../shared/views/use-filter-workspace.js';
import type { FilterPreset } from '../../../shared/views/use-list-toolbar.js';
import type { MyTaskRole } from '../components/task-mode-switch.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const VALID_ROLES = new Set<MyTaskRole>(['assignee', 'creator', 'coexecutor', 'observer']);
/** Максимальный размер сериализованных фильтров в одном query-параметре URL (защита от 414). */
const MAX_URL_JSON_BYTES = 4096;
/** Максимальная длина поискового запроса в URL (совпадает с контрактом API). */
const MAX_SEARCH_LENGTH = 128;
/** Маркер явно очищенных фильтров в URL (отличает ручной сброс от дефолтного `effectivePin`). */
const CLEAR_FILTERS_MARKER = 'clear';

/** Разобранное состояние журнала задач из URL search-параметров (#1970). */
export interface ParsedTasksUrlState {
  typeId: string | undefined;
  role: MyTaskRole | undefined;
  query: string;
  hasFilterOverride: boolean;
  filters: FilterState;
  activeBuiltinId: string | null;
  activeViewId: string | null;
  advancedTree: FilterGroup | null;
}

/** Патч URL search-параметров фильтров и поиска задач. */
export interface TasksFilterSearchPatch {
  q: string | undefined;
  f: string | undefined;
  preset: string | undefined;
  viewId: string | undefined;
  ft: string | undefined;
}

/** Валидирует UUID из query-параметра и приводит к нижнему регистру. */
function parseUuidParam(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().toLowerCase();
  return UUID_RE.test(trimmed) ? trimmed : undefined;
}

/** Проверяет, является ли значение обычным объектом (не массивом и не null). */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Безопасно разбирает `FilterState` из query-параметра `f`. */
function parseFiltersParam(raw: unknown): { explicit: boolean; filters: FilterState } {
  if (typeof raw !== 'string' || raw.length === 0) return { explicit: false, filters: {} };
  if (raw === CLEAR_FILTERS_MARKER) return { explicit: true, filters: {} };
  if (utf8ByteLength(raw) > MAX_URL_JSON_BYTES) return { explicit: false, filters: {} };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainObject(parsed)) return { explicit: false, filters: {} };
    const clean: FilterState = {};
    for (const [key, val] of Object.entries(parsed)) {
      if (isActiveFilter(val as FilterState[string])) {
        clean[key] = val as FilterState[string];
      }
    }
    return { explicit: true, filters: clean };
  } catch {
    return { explicit: false, filters: {} };
  }
}

/** Безопасно разбирает сложное дерево условий из query-параметра `ft`. */
function parseAdvancedTreeParam(raw: unknown): FilterGroup | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  if (utf8ByteLength(raw) > MAX_URL_JSON_BYTES) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      isPlainObject(parsed) &&
      parsed.kind === 'group' &&
      (parsed.logic === 'and' || parsed.logic === 'or') &&
      Array.isArray(parsed.items)
    ) {
      return parsed as unknown as FilterGroup;
    }
    return null;
  } catch {
    return null;
  }
}

/** Извлекает состояние типа, роли, поиска и фильтров из URL search-параметров `/tasks` (#1970). */
export function parseTasksUrlState(
  search: Record<string, unknown>,
  builtinPresets: readonly FilterPreset[] = [],
): ParsedTasksUrlState {
  const typeId = parseUuidParam(search.type);
  const role =
    typeof search.role === 'string' && VALID_ROLES.has(search.role as MyTaskRole)
      ? (search.role as MyTaskRole)
      : undefined;
  const query = typeof search.q === 'string' ? search.q.slice(0, MAX_SEARCH_LENGTH) : '';
  const viewId = parseUuidParam(search.viewId) ?? null;
  const preset =
    typeof search.preset === 'string' &&
    search.preset.trim().length > 0 &&
    search.preset.length <= 64
      ? search.preset.trim()
      : null;
  const advancedTree = parseAdvancedTreeParam(search.ft);
  const parsedFilters = parseFiltersParam(search.f);

  const hasFilterOverride = Boolean(
    parsedFilters.explicit || preset || viewId || advancedTree !== null,
  );
  // Если в URL передан только `preset` (без `f`), разворачиваем его состояние сразу,
  // чтобы фильтры применились на первом кадре без ожидания сервера.
  const filters = parsedFilters.explicit
    ? parsedFilters.filters
    : preset && !advancedTree
      ? resolveBuiltinFilterState(preset, builtinPresets)
      : {};

  return {
    typeId,
    role,
    query,
    hasFilterOverride,
    filters,
    activeBuiltinId: viewId ? null : preset,
    activeViewId: viewId,
    advancedTree,
  };
}

/** Преобразует разобранное состояние URL в `InitialFilterWorkspaceState` для `useFilterWorkspace`. */
export function toInitialFilterWorkspaceState(
  parsed: ParsedTasksUrlState,
): InitialFilterWorkspaceState {
  return {
    query: parsed.query,
    hasFilterOverride: parsed.hasFilterOverride,
    filters: parsed.filters,
    activeBuiltinId: parsed.activeBuiltinId,
    activeViewId: parsed.activeViewId,
    advancedTree: parsed.advancedTree,
  };
}

/** Формирует компактный патч search-параметров URL по текущему состоянию `useFilterWorkspace`. */
export function serializeTasksFilterSearch(params: {
  query: string;
  filters: FilterState;
  activeBuiltinId: string | null;
  activeViewId: string | null;
  advancedTree: FilterGroup | null;
  isUserTouched: boolean;
}): TasksFilterSearchPatch {
  const q = params.query.length > 0 ? params.query.slice(0, MAX_SEARCH_LENGTH) : undefined;
  if (!params.isUserTouched) {
    return { q, f: undefined, preset: undefined, viewId: undefined, ft: undefined };
  }

  const viewId = params.activeViewId ?? undefined;
  const preset = !viewId && params.activeBuiltinId ? params.activeBuiltinId : undefined;
  const ft =
    params.advancedTree && isFilterTreeWithinUrlLimit(params.advancedTree)
      ? JSON.stringify(params.advancedTree)
      : undefined;

  let f: string | undefined;
  if (!ft) {
    const clean: FilterState = {};
    for (const [key, val] of Object.entries(params.filters)) {
      if (isActiveFilter(val)) clean[key] = val;
    }
    if (Object.keys(clean).length === 0) {
      f = !viewId && !preset ? CLEAR_FILTERS_MARKER : undefined;
    } else {
      const serialized = JSON.stringify(clean);
      if (utf8ByteLength(serialized) <= MAX_URL_JSON_BYTES) {
        f = serialized;
      }
    }
  }

  return { q, f, preset, viewId, ft };
}

/** Проверяет, совпадает ли патч с текущими значениями в search-объекте маршрута. */
export function isTasksFilterSearchInSync(
  currentSearch: Record<string, unknown>,
  patch: TasksFilterSearchPatch,
): boolean {
  const norm = (val: unknown) => (typeof val === 'string' && val.length > 0 ? val : undefined);
  return (
    norm(currentSearch.q) === patch.q &&
    norm(currentSearch.f) === patch.f &&
    norm(currentSearch.preset) === patch.preset &&
    norm(currentSearch.viewId) === patch.viewId &&
    norm(currentSearch.ft) === patch.ft
  );
}

/**
 * Определяет, сужена ли выборка задач поиском, фильтром, ролью или типом (#1970):
 * - `true` → при пустом результате показываем «Ничего не найдено» + «Сбросить фильтры»;
 * - `false` → показываем онбординг «Здесь появятся ваши задачи» (или «Всё разобрано» для `my_actions`).
 */
export function hasNarrowingTaskFilters(params: {
  search: string;
  typeId: string | undefined;
  role: MyTaskRole | undefined;
  mode: TaskListMode;
  filters: FilterState;
  hasComplexTree: boolean;
  activeViewId: string | null;
  activeBuiltinId: string | null;
}): boolean {
  if (params.search.trim().length > 0) return true;
  if (params.typeId) return true;
  if (params.role) return true;
  if (params.mode === 'my_overdue') return true;
  if (params.hasComplexTree) return true;
  if (params.activeViewId) return true;

  for (const [key, value] of Object.entries(params.filters)) {
    if (!isActiveFilter(value)) continue;
    // Дефолтный срез завершённых за 14 дней не считается поисковым сужением.
    if (key === CLOSED_SLICE_FIELD_ID && value === '14') continue;
    // «Все доступные» расширяет выборку, а для чистой очереди «Требует действия» есть свой экран «Всё разобрано».
    if (key === 'scope' && (value === 'all' || value === 'my_actions')) continue;
    return true;
  }

  // Явный встроенный пресет (кроме дефолтного `recent_14d`, «Требует действия» и «Все доступные»).
  if (
    params.activeBuiltinId &&
    params.activeBuiltinId !== BUILTIN_TASK_RECENT_14D_ID &&
    params.activeBuiltinId !== 'attention' &&
    params.activeBuiltinId !== 'all-available'
  ) {
    return true;
  }

  return false;
}
