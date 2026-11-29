import { describe, expect, it } from 'vitest';
import type { Absence, UserListItem } from '@nodus/contracts';

import type { DepartmentOption } from '../../../shared/api/departments-list.js';
import { applyListFilters, type FilterState } from '../../../shared/views/list-filters.js';
import {
  ABSENCE_FILTER_PRESETS,
  absenceFilterDefs,
  absenceSubjectSearchText,
  narrowAbsences,
} from './absence-filter-fields.js';
import { buildSubjects } from './timeline-rows.js';

const dept = (id: string, name: string, depth: number): DepartmentOption => ({
  id,
  name,
  depth,
  isActive: true,
  headId: null,
  deputyIds: [],
});
const departments = [dept('co', 'Компания', 0), dept('bim', 'BIM', 1), dept('gr', 'Группа', 2)];

const user = (id: string, displayName: string, departmentId: string, managerId: string | null) =>
  ({
    id,
    displayName,
    departmentId,
    managerId,
    positionName: id === 'u1' ? 'Руководитель' : 'Инженер',
    departmentName: null,
    status: 'active',
    avatarUrl: null,
  }) as UserListItem;
const users = [
  user('u1', 'Анна Белая', 'bim', null),
  user('u2', 'Олег Серый', 'gr', 'u1'),
  user('u3', 'Иван Чёрный', 'co', 'u1'),
];

const absence = (id: string, userId: string, patch: Partial<Absence> = {}): Absence =>
  ({ id, userId, type: 'vacation', status: 'confirmed', ...patch }) as Absence;
const absences = [
  absence('a1', 'u1'),
  absence('a2', 'u2', { type: 'sick' }),
  absence('a3', 'u2', { status: 'planned' }),
];

const filter = (state: FilterState, query = '') =>
  applyListFilters(
    buildSubjects(users, absences),
    absenceFilterDefs(users, departments),
    state,
    query,
    absenceSubjectSearchText,
  ).map((subject) => subject.user.id);

describe('фильтры графика отсутствий (#1097)', () => {
  it('подразделение — вместе с вложенными; должность, руководитель, поиск', () => {
    expect(filter({ department: 'bim' })).toEqual(['u1', 'u2']);
    expect(filter({ department: 'gr' })).toEqual(['u2']);
    expect(filter({ position: 'Инженер' })).toEqual(['u2', 'u3']);
    expect(filter({ manager: 'u1' })).toEqual(['u2', 'u3']);
    expect(filter({}, 'серый')).toEqual(['u2']);
  });

  it('по отсутствиям сотрудника: причина, статус, наличие', () => {
    expect(filter({ absenceType: 'sick' })).toEqual(['u2']);
    expect(filter({ absenceStatus: 'planned' })).toEqual(['u2']);
    expect(filter({ presence: 'has' })).toEqual(['u1', 'u2']);
    expect(filter({ presence: 'none' })).toEqual(['u3']);
    expect(filter({ presence: 'no-vacation' })).toEqual(['u3']);
  });

  it('руководители в фильтре — только те, у кого есть подчинённые', () => {
    const manager = absenceFilterDefs(users, departments).find((def) => def.id === 'manager');
    expect(manager?.options?.map((option) => option.value)).toEqual(['u1']);
  });

  it('пресеты ссылаются на существующие поля фильтра', () => {
    const ids = new Set(absenceFilterDefs(users, departments).map((def) => def.id));
    for (const preset of ABSENCE_FILTER_PRESETS) {
      expect(Object.keys(preset.state).every((key) => ids.has(key))).toBe(true);
    }
  });
});

describe('narrowAbsences: какие записи рисовать', () => {
  const ids = (state: FilterState, plan: boolean) =>
    narrowAbsences(absences, state, plan).map((item) => item.id);

  it('без фильтров — все; причина и статус сужают полосы', () => {
    expect(ids({}, false)).toEqual(['a1', 'a2', 'a3']);
    expect(ids({ absenceType: 'sick' }, false)).toEqual(['a2']);
    expect(ids({ absenceStatus: 'planned' }, false)).toEqual(['a3']);
  });

  it('«График отпусков» оставляет трудовые отпуска, даже если выбрана другая причина', () => {
    expect(ids({ absenceType: 'sick' }, true)).toEqual(['a1', 'a3']);
  });
});
