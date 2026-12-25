import { useMemo } from 'react';
import type { CustomFieldValues, UserListItem } from '@nodus/contracts';
import {
  BUILTIN_EMPLOYEE_ACTIVE_ID,
  listSystemFieldLabel,
  matchesWithLayout,
  ui,
} from '@nodus/contracts';

import { useDepartmentsList } from '../api/departments-list.js';
import { usePositions } from '../api/positions.js';
import { useUsersList } from '../api/users-list.js';
import { useCustomFieldFilterDefs } from '../custom-fields/filter-defs.js';
import { customFieldValuesOf } from '../custom-fields/queries.js';
import { isFilterConditionValue, type FilterFieldDef, type FilterOption } from './list-filters.js';
import type { FilterPreset } from './use-list-toolbar.js';

/** Базовые видимые поля быстрого поповера Сотрудников по умолчанию (#1319). */
export const EMPLOYEE_DEFAULT_VISIBLE_FIELDS: readonly string[] = [
  'department',
  'position',
  'manager',
  'status',
];

/** Встроенные пресеты панели фильтра «Сотрудники» (#1873): по умолчанию закреплён
 *  пресет «Работающие» (`status = active`); снятие чипа или выбор «Все сотрудники»
 *  честно переводит поле «Статус» в «Все» и показывает всех сотрудников. */
export const EMPLOYEE_BUILTIN_PRESETS: FilterPreset[] = [
  { id: BUILTIN_EMPLOYEE_ACTIVE_ID, name: ui.employees.presetActive, state: { status: 'active' } },
  { id: 'invited', name: ui.employees.presetInvited, state: { status: 'invited' } },
  { id: 'deactivated', name: ui.employees.presetDeactivated, state: { status: 'deactivated' } },
  { id: 'all', name: ui.employees.presetAll, state: {} },
];

/** Возвращает `status`, если активен только простой фильтр статуса (без `viewId` и сложных правил),
 *  чтобы `EmployeesPage` фильтровал `useUsersList` на клиенте без двойного постраничного запроса (#1873). */
export function resolveEmployeeListSlice<T extends { status: string }>(
  items: readonly T[],
  toolbar: {
    filters: Record<string, unknown>;
    serverFilter: { filterTree?: unknown; viewId?: string };
    hasComplexTree: boolean;
  },
): { serverFilterActive: boolean; listItems: readonly T[] } {
  const keys = Object.keys(toolbar.filters).filter((k) => toolbar.filters[k] !== undefined);
  const clientStatus =
    !toolbar.serverFilter.viewId &&
    !toolbar.hasComplexTree &&
    keys.length === 1 &&
    keys[0] === 'status' &&
    typeof toolbar.filters.status === 'string'
      ? toolbar.filters.status
      : null;
  const serverFilterActive =
    !clientStatus && Boolean(toolbar.serverFilter.filterTree || toolbar.serverFilter.viewId);
  const listItems = clientStatus ? items.filter((u) => u.status === clientStatus) : items;
  return { serverFilterActive, listItems };
}

/** Поисковая строка сотрудника: имя + должность + отдел + почта. */
export const employeeSearchText = (u: UserListItem) =>
  `${u.displayName} ${u.positionName ?? ''} ${u.departmentName ?? ''} ${u.email}`;

/** Уникальные пары `(id, name)` из загруженных строк как запасной источник опций. */
function uniqueRefOptions(
  pairs: ReadonlyArray<readonly [string | null | undefined, string | null | undefined]>,
): FilterOption[] {
  const byId = new Map<string, string>();
  for (const [id, name] of pairs) {
    if (id && name && !byId.has(id)) byId.set(id, name);
  }
  return [...byId.entries()]
    .sort((a, b) => a[1].localeCompare(b[1], 'ru'))
    .map(([value, label]) => ({ value, label }));
}

/** Руководители из загруженного списка: id → имя и аватар (person-опции). */
function managerOptions(items: readonly UserListItem[]): FilterOption[] {
  const byId = new Map(items.map((user) => [user.id, user] as const));
  const ids = new Set(
    items.map((user) => user.managerId).filter((id): id is string => Boolean(id)),
  );
  return [...ids]
    .map((id) => byId.get(id))
    .filter((user): user is UserListItem => user !== undefined)
    .sort((a, b) => a.displayName.localeCompare(b.displayName, 'ru'))
    .map((user) => ({ value: user.id, label: user.displayName, avatarUrl: user.avatarUrl }));
}

/** Стабильный извлекатель кастомных полей сотрудника для мемоизации фильтров. */
const employeeCustomFieldValuesOf = (u: UserListItem): CustomFieldValues =>
  customFieldValuesOf(u as { customFields?: CustomFieldValues });

/**
 * Реестр фильтруемых полей Сотрудников (#768, #1319):
 * ключи 1:1 совпадают с `userFilterSqlSpec` (`fullName`, `email`, `department`,
 * `position`, `manager`, `status`, `createdAt`, `cf.*`).
 */
export function useEmployeeFilterDefs(
  options: { enabled?: boolean } = {},
): FilterFieldDef<UserListItem>[] {
  const enabled = options.enabled ?? true;
  const { data } = useUsersList({ enabled });
  const departments = useDepartmentsList({ enabled });
  const { data: positions } = usePositions('management', { enabled });
  // Кастомные поля области «Сотрудники» (#814, #1319) — фильтрация идёт сервером через `filterTree`.
  const customDefs = useCustomFieldFilterDefs<UserListItem>(
    'employee',
    employeeCustomFieldValuesOf,
    { enabled },
  );

  return useMemo(() => {
    if (!enabled) return [];
    const items = data?.items ?? [];
    const departmentOptions: FilterOption[] =
      departments.length > 0
        ? departments.filter((d) => d.isActive).map((d) => ({ value: d.id, label: d.name }))
        : uniqueRefOptions(items.map((u) => [u.departmentId, u.departmentName]));
    const positionOptions: FilterOption[] =
      positions && positions.length > 0
        ? [...positions]
            .sort((a, b) => a.name.localeCompare(b.name, 'ru'))
            .map((p) => ({ value: p.id, label: p.name }))
        : uniqueRefOptions(items.map((u) => [u.positionId, u.positionName]));

    const systemDefs: FilterFieldDef<UserListItem>[] = [
      {
        id: 'department',
        label: ui.employees.department,
        type: 'select',
        defaultVisible: true,
        options: departmentOptions,
        match: (u, v) => u.departmentId === v || u.departmentName === v,
      },
      {
        id: 'position',
        label: ui.employees.position,
        type: 'select',
        defaultVisible: true,
        options: positionOptions,
        match: (u, v) => u.positionId === v || u.positionName === v,
      },
      {
        id: 'manager',
        label: ui.employees.fieldManager,
        type: 'person',
        defaultVisible: true,
        options: managerOptions(items.filter((u) => u.status === 'active')),
        match: (u, v) => u.managerId === v,
      },
      {
        id: 'status',
        label: ui.employees.fieldStatus,
        type: 'select',
        defaultVisible: true,
        options: [
          { value: 'active', label: ui.employees.statusActive },
          { value: 'invited', label: ui.employees.statusInvited },
          { value: 'deactivated', label: ui.employees.statusDeactivated },
        ],
        match: (u, v) => {
          if (isFilterConditionValue(v)) {
            if (v.op === 'not_empty') return true;
            if (v.op === 'empty') return false;
            if (v.op === 'ne') return u.status !== v.value;
            if (v.op === 'in' && Array.isArray(v.value)) return v.value.includes(u.status);
            if (v.op === 'not_in' && Array.isArray(v.value)) return !v.value.includes(u.status);
            return u.status === v.value;
          }
          return u.status === v;
        },
      },
      {
        id: 'fullName',
        label: listSystemFieldLabel('employee', 'fullName'),
        type: 'text',
        match: (u, v) => (typeof v === 'string' ? matchesWithLayout(u.displayName, v) : true),
      },
      {
        id: 'email',
        label: listSystemFieldLabel('employee', 'email'),
        type: 'text',
        match: (u, v) => (typeof v === 'string' ? matchesWithLayout(u.email, v) : true),
      },
      {
        id: 'createdAt',
        label: listSystemFieldLabel('employee', 'createdAt'),
        type: 'dateRange',
        match: () => true,
      },
    ];
    return [...systemDefs, ...customDefs];
  }, [enabled, customDefs, data, departments, positions]);
}
