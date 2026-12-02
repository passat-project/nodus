import {
  ABSENCE_TYPE_ORDER,
  absenceTypeSchema,
  ui,
  type Absence,
  type AbsenceStatus,
  type AbsenceType,
  type UserListItem,
} from '@nodus/contracts';

import type { DepartmentOption } from '../../../shared/api/departments-list.js';
import type {
  FilterFieldDef,
  FilterOption,
  FilterState,
} from '../../../shared/views/list-filters.js';
import type { FilterPreset } from '../../../shared/views/use-list-toolbar.js';
import { departmentScope, type AbsenceSubject } from './timeline-rows.js';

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

/**
 * Реестр фильтров графика отсутствий (стандарт списков — панель из строки
 * поиска): сотрудник фильтруется по подразделению (вместе с вложенными),
 * должности и руководителю, а также по своим отсутствиям за период — причине,
 * статусу и наличию. Чистая функция: справочники — входом.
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
      id: 'department',
      label: ui.employees.department,
      type: 'select',
      options: departments.map((item) => ({ value: item.id, label: item.name })),
      match: ({ user }, value) => {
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
      match: ({ user }, value) => user.positionName === value,
    },
    {
      id: 'manager',
      label: ui.employees.fieldManager,
      type: 'person',
      options: managerOptions(users),
      match: ({ user }, value) => user.managerId === value,
    },
    {
      id: 'absenceType',
      label: ui.absences.fieldType,
      type: 'select',
      options: ABSENCE_TYPE_ORDER.map((type) => ({ value: type, label: ui.absences.types[type] })),
      match: ({ absences }, value) => absences.some((absence) => absence.type === value),
    },
    {
      id: 'absenceStatus',
      label: ui.absences.fieldStatus,
      type: 'select',
      options: [
        { value: 'planned', label: ui.absences.planned },
        { value: 'confirmed', label: ui.absences.confirmed },
      ],
      match: ({ absences }, value) => absences.some((absence) => absence.status === value),
    },
    {
      id: 'presence',
      label: ui.absences.filterPresence,
      type: 'select',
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
