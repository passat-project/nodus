/* eslint-disable nodus-internal/max-lines-warn -- сериализация, строгая zod-валидация URL-фильтров и классификация пустого состояния журнала задач (#1970) */
import {
  BUILTIN_TASK_RECENT_14D_ID,
  FILTER_LIMITS,
  actorTokenSchema,
  filterGroupSchema,
  filterOpSchema,
  relativeDateValueSchema,
  utf8ByteLength,
  type FilterGroup,
  type TaskListMode,
} from '@nodus/contracts';
import { z } from 'zod';

import {
  CLOSED_SLICE_FIELD_ID,
  isFilterTreeWithinUrlLimit,
} from '../../../shared/views/filter-tree-codec.js';
import { resolveBuiltinFilterState } from '../../../shared/views/filter-workspace-helpers.js';
import {
  isActiveFilter,
  type FilterConditionValue,
  type FilterState,
} from '../../../shared/views/list-filters.js';
import type { InitialFilterWorkspaceState } from '../../../shared/views/use-filter-workspace.js';
import type { FilterPreset } from '../../../shared/views/use-list-toolbar.js';
import type { MyTaskRole } from '../components/task-mode-switch.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SAFE_FILTER_KEY_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_ROLES = new Set<MyTaskRole>(['assignee', 'creator', 'coexecutor', 'observer']);
const MAX_URL_JSON_BYTES = 4096;
const MAX_SEARCH_LENGTH = 128;
const MAX_FILTER_KEYS = 40;
const MAX_LABEL_KEYS = 50;
const CLEAR_FILTERS_MARKER = 'clear';

/** Схема диапазона дат или чисел в query-параметре `f` (#1970). */
const urlRangeSchema = z
  .object({
    from: z.union([z.string().max(32), z.number().finite()]).optional(),
    to: z.union([z.string().max(32), z.number().finite()]).optional(),
  })
  .strict()
  .refine((v) => v.from !== undefined || v.to !== undefined);

/** Схема словаря подписей в `FilterConditionValue`: строго строковые значения без прототипных ключей. */
const urlLabelsSchema = z.record(z.string().max(128), z.string().max(256)).refine((rec) => {
  const keys = Object.keys(rec);
  return keys.length <= MAX_LABEL_KEYS && keys.every((k) => !FORBIDDEN_KEYS.has(k));
});

/** Схема расширенного условия фильтра `FilterConditionValue` из URL. */
const urlFilterConditionSchema = z
  .object({
    __cond: z.literal(true),
    op: filterOpSchema,
    value: z
      .union([
        z.string().max(500),
        z.number().finite(),
        z.boolean(),
        urlRangeSchema,
        relativeDateValueSchema,
        actorTokenSchema,
        z.array(z.string().max(500)).max(FILTER_LIMITS.maxValuesPerRule),
        z.array(actorTokenSchema).max(FILTER_LIMITS.maxValuesPerRule),
      ])
      .optional(),
    labels: urlLabelsSchema.optional(),
  })
  .strict();

/** Схема одного значения `FilterState[key]` из query-параметра `f`. */
const urlFilterValueSchema = z.union([
  z.string().max(500),
  urlRangeSchema,
  urlFilterConditionSchema,
]);

/** Разобранное состояние журнала задач из URL search-параметров (#1970, #1994). */
export interface ParsedTasksUrlState {
  typeId: string | undefined;
  mode: TaskListMode | undefined;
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

/** Извлекает строку поиска с поддержкой чисел от `defaultParseSearch` TanStack Router (`?q=42`). */
function parseQueryParam(raw: unknown): string {
  if (typeof raw === 'string') return raw.slice(0, MAX_SEARCH_LENGTH);
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return String(raw).slice(0, MAX_SEARCH_LENGTH);
  }
  return '';
}

/** Безопасно извлекает JSON-объект из строки или уже распарсенного `defaultParseSearch` значения. */
function decodeBoundedJsonObject(raw: unknown): Record<string, unknown> | null {
  if (typeof raw === 'string') {
    if (raw.length === 0 || utf8ByteLength(raw) > MAX_URL_JSON_BYTES) return null;
    try {
      const parsed: unknown = JSON.parse(raw);
      return isPlainObject(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  if (isPlainObject(raw)) {
    try {
      const serialized = JSON.stringify(raw);
      return utf8ByteLength(serialized) <= MAX_URL_JSON_BYTES ? raw : null;
    } catch {
      return null;
    }
  }
  return null;
}

/** Безопасно разбирает `FilterState` из query-параметра `f` со строгой zod-валидацией и защитой от prototype pollution. */
function parseFiltersParam(raw: unknown): { explicit: boolean; filters: FilterState } {
  if (raw === CLEAR_FILTERS_MARKER) return { explicit: true, filters: {} };
  const parsed = decodeBoundedJsonObject(raw);
  if (!parsed) return { explicit: false, filters: {} };
  const rawKeys = Object.keys(parsed);
  if (rawKeys.length > MAX_FILTER_KEYS) return { explicit: false, filters: {} };
  const clean: FilterState = {};
  let validCount = 0;
  for (const key of rawKeys) {
    if (!Object.hasOwn(parsed, key)) continue;
    if (FORBIDDEN_KEYS.has(key) || !SAFE_FILTER_KEY_RE.test(key)) continue;
    const checked = urlFilterValueSchema.safeParse(parsed[key]);
    if (!checked.success) continue;
    const val = checked.data as FilterState[string];
    if (isActiveFilter(val)) {
      clean[key] =
        typeof val === 'object' && val !== null && '__cond' in val && val.labels
          ? ({
              ...val,
              labels: Object.fromEntries(Object.entries(val.labels)),
            } as FilterConditionValue)
          : val;
      validCount += 1;
    }
  }
  // Если в `f` передали только мусорные/опасные ключи, не считаем его явным сбросом.
  if (rawKeys.length > 0 && validCount === 0) return { explicit: false, filters: {} };
  return { explicit: true, filters: clean };
}

/** Безопасно разбирает сложное дерево условий из `ft` через строгую `filterGroupSchema` из `@nodus/contracts`. */
function parseAdvancedTreeParam(raw: unknown): FilterGroup | null {
  const candidate = decodeBoundedJsonObject(raw);
  if (!candidate) return null;
  const parsed = filterGroupSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

/** Извлекает состояние типа, режима, роли, поиска и фильтров из URL search-параметров `/tasks` (#1970, #1994). */
export function parseTasksUrlState(
  search: Record<string, unknown>,
  builtinPresets: readonly FilterPreset[] = [],
): ParsedTasksUrlState {
  const typeId = parseUuidParam(search.type);
  const mode: TaskListMode | undefined = search.mode === 'all' ? 'all' : undefined;
  const role =
    typeof search.role === 'string' && VALID_ROLES.has(search.role as MyTaskRole)
      ? (search.role as MyTaskRole)
      : undefined;
  const query = parseQueryParam(search.q);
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
  const filters = parsedFilters.explicit
    ? parsedFilters.filters
    : preset && !advancedTree
      ? resolveBuiltinFilterState(preset, builtinPresets)
      : {};

  return {
    typeId,
    mode,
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

/** Нормализует строковый или JSON-объектный параметр из `useSearch()` для сравнения с патчем. */
function normSearchJsonOrString(val: unknown): string | undefined {
  if (typeof val === 'string') return val.length > 0 ? val : undefined;
  if (isPlainObject(val)) {
    try {
      const serialized = JSON.stringify(val);
      return utf8ByteLength(serialized) <= MAX_URL_JSON_BYTES ? serialized : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** Проверяет, совпадает ли патч с текущими значениями в search-объекте маршрута (включая `defaultParseSearch`). */
export function isTasksFilterSearchInSync(
  currentSearch: Record<string, unknown>,
  patch: TasksFilterSearchPatch,
): boolean {
  const normQuery = (val: unknown) => {
    const parsed = parseQueryParam(val);
    return parsed.length > 0 ? parsed : undefined;
  };
  const normStr = (val: unknown) => (typeof val === 'string' && val.length > 0 ? val : undefined);
  return (
    normQuery(currentSearch.q) === patch.q &&
    normSearchJsonOrString(currentSearch.f) === patch.f &&
    normStr(currentSearch.preset) === patch.preset &&
    normStr(currentSearch.viewId) === patch.viewId &&
    normSearchJsonOrString(currentSearch.ft) === patch.ft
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
  if (params.mode === 'my_overdue' || params.mode === 'my_unread') return true;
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
    params.activeBuiltinId !== 'my-actions' &&
    params.activeBuiltinId !== 'all-available'
  ) {
    return true;
  }

  return false;
}
