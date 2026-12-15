import { describe, expect, it } from 'vitest';
import type { Absence, UserListItem } from '@nodus/contracts';

import type { DepartmentOption } from '../../../shared/api/departments-list.js';
import { applyListFilters, type FilterState } from '../../../shared/views/list-filters.js';
import {
  ABSENCE_DEFAULT_VISIBLE_FIELDS,
  ABSENCE_EXCLUDE_FROM_SERVER_TREE,
  ABSENCE_FIELD_KEY_MAP,
  ABSENCE_FILTER_PRESETS,
  ABSENCE_REVERSE_KEY_MAP,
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

describe('absence-filter-fields: расширенные условия и все поля', () => {
  const defs = absenceFilterDefs(users, departments);
  const subjects = buildSubjects(users, absences);
  const subNoDept = {
    user: { ...users[2]!, departmentId: null, positionName: null, departmentName: 'Отдел' },
    absences: [],
  };
  const defOf = (id: string) => defs.find((d) => d.id === id)!;

  it('экспортирует маппинги ключей, видимые поля и формирует строку поиска', () => {
    expect(ABSENCE_DEFAULT_VISIBLE_FIELDS).toEqual([
      'user',
      'department',
      'absenceType',
      'absenceStatus',
    ]);
    expect(ABSENCE_EXCLUDE_FROM_SERVER_TREE.has('presence')).toBe(true);
    expect(ABSENCE_FIELD_KEY_MAP.absenceType).toBe('type');
    expect(ABSENCE_REVERSE_KEY_MAP.status).toBe('absenceStatus');
    expect(absenceSubjectSearchText(subNoDept)).toContain('Отдел');
  });

  it('поле user: плоский id, empty/not_empty, токены user и не-user', () => {
    const def = defOf('user');
    const u1Uuid = '00000000-0000-4000-8000-000000000001';
    const subUuid = { ...subjects[0]!, user: { ...subjects[0]!.user, id: u1Uuid } };
    expect(def.match(subjects[0]!, 'u1')).toBe(true);
    expect(def.match(subjects[1]!, 'u1')).toBe(false);
    expect(def.match(subjects[0]!, { __cond: true, op: 'empty' })).toBe(true);
    expect(
      def.match(subUuid, { __cond: true, op: 'in', value: [{ kind: 'user', id: u1Uuid }] }),
    ).toBe(true);
    expect(
      def.match(subUuid, { __cond: true, op: 'not_in', value: [{ kind: 'user', id: u1Uuid }] }),
    ).toBe(false);
    expect(def.match(subjects[2]!, { __cond: true, op: 'in', value: [{ kind: 'me' }] })).toBe(
      false,
    );
    expect(def.match(subjects[0]!, { __cond: true, op: 'in', value: [{ kind: 'me' }] })).toBe(true);
  });

  it('поле department: empty/not_empty, eq/ne, удалённый отдел в справочнике', () => {
    const def = defOf('department');
    expect(def.match(subNoDept, { __cond: true, op: 'empty' })).toBe(true);
    expect(def.match(subjects[0]!, { __cond: true, op: 'not_empty' })).toBe(true);
    expect(def.match(subjects[1]!, { __cond: true, op: 'eq', value: 'bim' })).toBe(true);
    expect(def.match(subjects[2]!, { __cond: true, op: 'ne', value: 'bim' })).toBe(true);
    expect(def.match(subjects[0]!, { __cond: true, op: 'eq', value: 123 })).toBe(true);
    expect(def.match(subjects[0]!, 'deleted-dept-id')).toBe(true);
    expect(def.match(subjects[0]!, { from: '2026-01-01' })).toBe(true);
  });

  it('поля position и manager: операторы empty/not_empty, eq/ne и in/not_in', () => {
    const pos = defOf('position');
    expect(pos.match(subNoDept, { __cond: true, op: 'empty' })).toBe(true);
    expect(pos.match(subjects[0]!, { __cond: true, op: 'not_empty' })).toBe(true);
    expect(pos.match(subjects[0]!, { __cond: true, op: 'eq', value: 'Руководитель' })).toBe(true);
    expect(pos.match(subjects[1]!, { __cond: true, op: 'ne', value: 'Руководитель' })).toBe(true);
    expect(pos.match(subjects[0]!, { __cond: true, op: 'eq', value: 42 })).toBe(true);

    const mgr = defOf('manager');
    expect(mgr.match(subjects[0]!, { __cond: true, op: 'empty' })).toBe(true);
    expect(mgr.match(subjects[1]!, { __cond: true, op: 'not_empty' })).toBe(true);
    expect(
      mgr.match(subjects[0]!, { __cond: true, op: 'not_in', value: [{ kind: 'user', id: 'u1' }] }),
    ).toBe(true);
    expect(
      mgr.match(subjects[1]!, { __cond: true, op: 'in', value: [{ kind: 'user', id: 'u1' }] }),
    ).toBe(true);
    expect(mgr.match(subjects[0]!, { from: 'a' })).toBe(true);
  });

  it('поля absenceType, absenceStatus, dateFrom, dateTo и presence с условиями', () => {
    expect(
      defOf('absenceType').match(subjects[0]!, { __cond: true, op: 'in', value: ['sick'] }),
    ).toBe(true);
    expect(
      defOf('absenceStatus').match(subNoDept, { __cond: true, op: 'eq', value: 'planned' }),
    ).toBe(false);
    expect(defOf('dateFrom').match(subjects[0]!, { from: '2026-01-01' })).toBe(true);
    expect(defOf('dateTo').match(subNoDept, { to: '2026-12-31' })).toBe(false);
    expect(defOf('presence').match(subNoDept, 'unknown')).toBe(true);
  });
});
