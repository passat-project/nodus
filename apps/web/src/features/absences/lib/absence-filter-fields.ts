import {
  ABSENCE_TYPE_ORDER,
  absenceTypeSchema,
  isActorToken,
  listSystemFieldLabel,
  ui,
  type Absence,
  type AbsenceStatus,
  type AbsenceType,
  type UserListItem,
} from '@nodus/contracts';

import type { DepartmentOption } from '../../../shared/api/departments-list.js';
import {
  isFilterConditionValue,
  type FilterFieldDef,
  type FilterOption,
  type FilterState,
  type FilterValue,
} from '../../../shared/views/list-filters.js';
import type { FilterPreset } from '../../../shared/views/use-list-toolbar.js';
import { departmentScope, type AbsenceSubject } from './timeline-rows.js';

/** Поля графика по умолчанию в панели быстрого фильтра (#1319). */
export const ABSENCE_DEFAULT_VISIBLE_FIELDS: readonly string[] = [
  'user',
  'department',
  'absenceType',
  'absenceStatus',
];

/** Поля профиля/наличия, которые применяются клиентом и не уходят в `GET /absences?filterTree`. */
export const ABSENCE_EXCLUDE_FROM_SERVER_TREE: ReadonlySet<string> = new Set([
  'position',
  'manager',
  'presence',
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

function matchUserCondition(userId: string, value: FilterValue): boolean {
  if (typeof value === 'string') return userId === value;
  if (!isFilterConditionValue(value)) return true;
  if (value.op === 'empty' || value.op === 'not_empty') return true;
  const tokens = Array.isArray(value.value) ? value.value : [];
  const directIds = tokens
    .filter((t): t is { kind: 'user'; id: string } => isActorToken(t) && t.kind === 'user')
    .map((t) => t.id);
  const hasOtherTokens = tokens.some((t) => !isActorToken(t) || t.kind !== 'user');
  if (hasOtherTokens || directIds.length === 0) return true;
  return value.op === 'not_in' ? !directIds.includes(userId) : directIds.includes(userId);
}

/**
 * Реестр фильтров графика отсутствий (стандарт списков — панель из строки
 * поиска): сотрудник фильтруется по себе, подразделению (вместе с вложенными),
 * должности и руководителю, а также по отсутствиям — причине, статусу, датам и наличию.
 */
export function absenceFilterDefs(
  users: readonly UserListItem[],
  departments: readonly DepartmentOption[],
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
        isFilterConditionValue(value) &&
        Array.isArray(value.value) &&
        value.value.some((t) => !isActorToken(t) || t.kind !== 'user')
          ? absences.length > 0
          : matchUserCondition(user.id, value),
    },
    {
      id: 'department',
      label: ui.employees.department,
      type: 'select',
      defaultVisible: true,
      options: departments.map((item) => ({ value: item.id, label: item.name })),
      match: ({ user }, value) => {
        if (isFilterConditionValue(value)) {
          if (value.op === 'empty') return !user.departmentId;
          if (value.op === 'not_empty') return Boolean(user.departmentId);
          if (typeof value.value !== 'string') return true;
          const inDept = Boolean(user.departmentId && scopeOf(value.value).has(user.departmentId));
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
      match: ({ user }, value) => {
        if (typeof value === 'string') return user.managerId === value;
        if (!isFilterConditionValue(value)) return true;
        if (value.op === 'empty') return !user.managerId;
        if (value.op === 'not_empty') return Boolean(user.managerId);
        return user.managerId ? matchUserCondition(user.managerId, value) : value.op === 'not_in';
      },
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
  ];
}

/** Быстрые фильтры панели: то, о чём отдел кадров спрашивает каждый день. */
export const ABSENCE_FILTER_PRESETS: FilterPreset[] = [
  { id: 'absent', name: ui.absences.presetAbsent, state: { presence: 'has' } },
  { id: 'vacations', name: ui.absences.presetVacations, state: { absenceType: 'vacation' } },
  { id: 'sick', name: ui.absences.presetSick, state: { absenceType: 'sick' } },
  { id: 'trips', name: ui.absences.presetTrips, state: { absenceType: 'business_trip' } },
  { id: 'no-vacation', name: ui.absences.presetNoVacation, state: { presence: 'no-vacation' } },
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
