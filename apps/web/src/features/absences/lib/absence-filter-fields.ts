import {
  ABSENCE_TYPE_ORDER,
  absenceTypeSchema,
  listSystemFieldLabel,
  ui,
  type Absence,
  type AbsenceStatus,
  type AbsenceType,
  type RoleMembers,
  type UserListItem,
} from '@nodus/contracts';

import type { DepartmentOption } from '../../../shared/api/departments-list.js';
import {
  isFilterConditionValue,
  type FilterFieldDef,
  type FilterOption,
  type FilterState,
} from '../../../shared/views/list-filters.js';
import type { FilterPreset } from '../../../shared/views/use-list-toolbar.js';
import {
  activeDepartmentScope,
  matchAbsenceActorField,
  type AbsenceActorFilterContext,
} from './absence-actor-match.js';
import { departmentScope, type AbsenceSubject } from './timeline-rows.js';

/** Поля графика по умолчанию в панели быстрого фильтра (#1319, #1873). */
export const ABSENCE_DEFAULT_VISIBLE_FIELDS: readonly string[] = [
  'user',
  'department',
  'absenceType',
  'absenceStatus',
  'deactivated',
];

/** Поля профиля/наличия, которые применяются клиентом (или отдельным query-флагом) и не уходят в `GET /absences?filterTree`. */
export const ABSENCE_EXCLUDE_FROM_SERVER_TREE: ReadonlySet<string> = new Set([
  'position',
  'manager',
  'presence',
  'deactivated',
]);

/** Маппинг UI-ключей графика отсутствий на ключи `ABSENCE_EVAL_SPEC` сервера. */
export const ABSENCE_FIELD_KEY_MAP: Readonly<Record<string, string>> = {
  absenceType: 'type',
  absenceStatus: 'status',
};

/** Обратный маппинг ключей `ABSENCE_EVAL_SPEC` сервера в UI-ключи поповера. */
export const ABSENCE_REVERSE_KEY_MAP: Readonly<Record<string, string>> = {
  type: 'absenceType',
  status: 'absenceStatus',
};

/** Поисковая строка строки графика: имя, должность и подразделение. */
export const absenceSubjectSearchText = ({ user }: AbsenceSubject): string =>
  `${user.displayName} ${user.positionName ?? ''} ${user.departmentName ?? ''}`;

function uniqueOptions(values: (string | null | undefined)[]): FilterOption[] {
  return [...new Set(values.filter((value): value is string => Boolean(value)))]
    .sort((a, b) => a.localeCompare(b, 'ru'))
    .map((value) => ({ value, label: value }));
}

function managerOptions(users: readonly UserListItem[]): FilterOption[] {
  const byId = new Map(users.map((user) => [user.id, user] as const));
  return [...new Set(users.map((user) => user.managerId))]
    .map((id) => (id ? byId.get(id) : undefined))
    .filter((user): user is UserListItem => user !== undefined)
    .sort((a, b) => a.displayName.localeCompare(b.displayName, 'ru'))
    .map((user) => ({ value: user.id, label: user.displayName, avatarUrl: user.avatarUrl }));
}

/** Дополнительный контекст фильтрации субъектов графика отсутствий. */
export interface AbsenceFilterContext {
  meId?: string;
  roleMembersByRoleId?: ReadonlyMap<string, RoleMembers>;
}

/**
 * Реестр фильтров графика отсутствий (стандарт списков — панель из строки
 * поиска): сотрудник фильтруется по себе, подразделению (вместе с вложенными),
 * должности и руководителю, а также по отсутствиям — причине, статусу, датам и наличию.
 */
export function absenceFilterDefs(
  users: readonly UserListItem[],
  departments: readonly DepartmentOption[],
  context: AbsenceFilterContext = {},
): FilterFieldDef<AbsenceSubject>[] {
  const scopes = new Map<string, Set<string>>();
  const scopeOf = (id: string): Set<string> => {
    let scope = scopes.get(id);
    if (!scope) {
      scope = departmentScope(departments, id);
      scopes.set(id, scope);
    }
    return scope;
  };
  const activeScopes = new Map<string, Set<string>>();
  const activeScopeOf = (id: string): Set<string> => {
    let scope = activeScopes.get(id);
    if (!scope) {
      scope = activeDepartmentScope(departments, id);
      activeScopes.set(id, scope);
    }
    return scope;
  };
  const actorCtx: AbsenceActorFilterContext = {
    meId: context.meId,
    departments,
    usersById: new Map(users.map((u) => [u.id, u] as const)),
    roleMembersByRoleId: context.roleMembersByRoleId,
    activeScopeOf,
  };
  return [
    {
      id: 'user',
      label: listSystemFieldLabel('absence', 'user'),
      type: 'person',
      defaultVisible: true,
      options: [...users]
        .sort((a, b) => a.displayName.localeCompare(b.displayName, 'ru'))
        .map((u) => ({ value: u.id, label: u.displayName, avatarUrl: u.avatarUrl })),
      match: ({ user, absences }, value) =>
        matchAbsenceActorField(user.id, value, actorCtx, { hasServerMatch: absences.length > 0 }),
    },
    {
      id: 'department',
      label: ui.employees.department,
      type: 'select',
      defaultVisible: true,
      options: departments.map((item) => ({ value: item.id, label: item.name })),
      match: ({ user }, value) => {
        /** Проверяет принадлежность отдела сотрудника хотя бы к одному поддереву без лишних аллокаций Set (#1917). */
        const matchesAnyDept = (ids: readonly string[]): boolean => {
          const deptId = user.departmentId;
          if (!deptId) return false;
          return ids.some((id) => {
            const sub = scopeOf(id);
            return sub.size > 0 ? sub.has(deptId) : id === deptId;
          });
        };
        if (isFilterConditionValue(value)) {
          if (value.op === 'empty') return !user.departmentId;
          if (value.op === 'not_empty') return Boolean(user.departmentId);
          if (value.op === 'in' || value.op === 'not_in') {
            const rawIds = Array.isArray(value.value)
              ? value.value.filter(
                  (item): item is string => typeof item === 'string' && item.length > 0,
                )
              : typeof value.value === 'string' && value.value.length > 0
                ? [value.value]
                : [];
            if (rawIds.length === 0) return true;
            const inAny = matchesAnyDept(rawIds);
            return value.op === 'not_in' ? !inAny : inAny;
          }
          if (typeof value.value !== 'string') return true;
          const inDept = matchesAnyDept([value.value]);
          return value.op === 'ne' ? !inDept : inDept;
        }
        if (typeof value !== 'string') return true;
        // Если сохранённый отдел удалён/отсутствует в справочнике — не скрываем весь график.
        if (departments.length > 0 && !departments.some((item) => item.id === value)) return true;
        return !!user.departmentId && scopeOf(value).has(user.departmentId);
      },
    },
    {
      id: 'position',
      label: ui.employees.position,
      type: 'select',
      options: uniqueOptions(users.map((user) => user.positionName)),
      match: ({ user }, value) => {
        if (isFilterConditionValue(value)) {
          if (value.op === 'empty') return !user.positionName;
          if (value.op === 'not_empty') return Boolean(user.positionName);
          if (value.op === 'in' || value.op === 'not_in') {
            const rawNames = Array.isArray(value.value)
              ? value.value.filter(
                  (item): item is string => typeof item === 'string' && item.length > 0,
                )
              : typeof value.value === 'string' && value.value.length > 0
                ? [value.value]
                : [];
            if (rawNames.length === 0) return true;
            const inAny = Boolean(user.positionName && rawNames.includes(user.positionName));
            return value.op === 'not_in' ? !inAny : inAny;
          }
          if (typeof value.value !== 'string') return true;
          return value.op === 'ne'
            ? user.positionName !== value.value
            : user.positionName === value.value;
        }
        return user.positionName === value;
      },
    },
    {
      id: 'manager',
      label: ui.employees.fieldManager,
      type: 'person',
      options: managerOptions(users),
      match: ({ user }, value) => matchAbsenceActorField(user.managerId, value, actorCtx),
    },
    {
      id: 'absenceType',
      label: ui.absences.fieldType,
      type: 'select',
      defaultVisible: true,
      options: ABSENCE_TYPE_ORDER.map((type) => ({ value: type, label: ui.absences.types[type] })),
      match: ({ absences }, value) => {
        if (isFilterConditionValue(value)) return absences.length > 0;
        return absences.some((absence) => absence.type === value);
      },
    },
    {
      id: 'absenceStatus',
      label: ui.absences.fieldStatus,
      type: 'select',
      defaultVisible: true,
      options: [
        { value: 'planned', label: ui.absences.planned },
        { value: 'confirmed', label: ui.absences.confirmed },
      ],
      match: ({ absences }, value) => {
        if (isFilterConditionValue(value)) return absences.length > 0;
        return absences.some((absence) => absence.status === value);
      },
    },
    {
      id: 'dateFrom',
      label: listSystemFieldLabel('absence', 'dateFrom'),
      type: 'dateRange',
      match: ({ absences }) => absences.length > 0,
    },
    {
      id: 'dateTo',
      label: listSystemFieldLabel('absence', 'dateTo'),
      type: 'dateRange',
      match: ({ absences }) => absences.length > 0,
    },
    {
      id: 'presence',
      label: ui.absences.filterPresence,
      type: 'select',
      simpleOnly: true,
      options: [
        { value: 'has', label: ui.absences.presenceHas },
        { value: 'none', label: ui.absences.presenceNone },
        { value: 'no-vacation', label: ui.absences.presenceNoVacation },
      ],
      match: ({ absences }, value) => {
        if (value === 'has') return absences.length > 0;
        if (value === 'none') return absences.length === 0;
        if (value === 'no-vacation')
          return !absences.some((absence) => absence.type === 'vacation');
        return true;
      },
    },
    {
      id: 'deactivated',
      label: ui.absences.filterDeactivated,
      type: 'select',
      defaultVisible: true,
      simpleOnly: true,
      placeholder: ui.absences.deactivatedHidden,
      options: [
        { value: 'include', label: ui.absences.deactivatedInclude },
        { value: 'only', label: ui.absences.deactivatedOnly },
      ],
      match: ({ user }, value) => {
        if (value === 'only') return user.status === 'deactivated';
        return true;
      },
    },
  ];
}

/** Быстрые фильтры панели: то, о чём отдел кадров спрашивает каждый день. */
export const ABSENCE_FILTER_PRESETS: FilterPreset[] = [
  { id: 'absent', name: ui.absences.presetAbsent, state: { presence: 'has' } },
  { id: 'vacations', name: ui.absences.presetVacations, state: { absenceType: 'vacation' } },
  { id: 'sick', name: ui.absences.presetSick, state: { absenceType: 'sick' } },
  { id: 'trips', name: ui.absences.presetTrips, state: { absenceType: 'business_trip' } },
  { id: 'no-vacation', name: ui.absences.presetNoVacation, state: { presence: 'no-vacation' } },
  {
    id: 'with-deactivated',
    name: ui.absences.presetWithDeactivated,
    state: { deactivated: 'include' },
  },
];

/**
 * Какие записи рисовать полосами: фильтр причины и статуса сужает и сами
 * полосы (выбрали «Больничный» — видны только больничные), режим «График
 * отпусков» оставляет трудовые отпуска.
 */
export function narrowAbsences(
  absences: readonly Absence[],
  filters: FilterState,
  vacationPlan: boolean,
): Absence[] {
  const typeFilter = absenceTypeSchema.safeParse(filters.absenceType);
  const type: AbsenceType | null = vacationPlan
    ? 'vacation'
    : typeFilter.success
      ? typeFilter.data
      : null;
  const status: AbsenceStatus | null =
    filters.absenceStatus === 'planned' || filters.absenceStatus === 'confirmed'
      ? filters.absenceStatus
      : null;
  if (!type && !status) return [...absences];
  return absences.filter(
    (absence) => (!type || absence.type === type) && (!status || absence.status === status),
  );
}
