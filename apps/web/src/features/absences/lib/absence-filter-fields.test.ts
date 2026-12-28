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
      'deactivated',
    ]);
    expect(defOf('deactivated').placeholder).toBe('Скрыты');
    expect(ABSENCE_EXCLUDE_FROM_SERVER_TREE.has('presence')).toBe(true);
    expect(ABSENCE_FIELD_KEY_MAP.absenceType).toBe('type');
    expect(ABSENCE_REVERSE_KEY_MAP.status).toBe('absenceStatus');
    expect(absenceSubjectSearchText(subNoDept)).toContain('Отдел');
  });

  it('поле user: плоский id, empty/not_empty, токены user, me, department, department_head и role (вкл. без отсутствий)', () => {
    const dCo = '00000000-0000-4000-8000-0000000000d0';
    const dBim = '00000000-0000-4000-8000-0000000000d1';
    const dGr = '00000000-0000-4000-8000-0000000000d2';
    const dArch = '00000000-0000-4000-8000-0000000000d3';
    const dArchChild = '00000000-0000-4000-8000-0000000000d4';
    const rBim = '00000000-0000-4000-8000-0000000000a1';
    const u1Uuid = '00000000-0000-4000-8000-000000000001';
    const u2Uuid = '00000000-0000-4000-8000-000000000002';
    const u3Uuid = '00000000-0000-4000-8000-000000000003';
    const u4Uuid = '00000000-0000-4000-8000-000000000004';
    const u5Uuid = '00000000-0000-4000-8000-000000000005';
    const u6Uuid = '00000000-0000-4000-8000-000000000006';

    const u1x = user(u1Uuid, 'Анна Белая', dBim, null);
    const u2x = user(u2Uuid, 'Олег Серый', dGr, u1Uuid);
    const u3x = user(u3Uuid, 'Иван Чёрный', dCo, u1Uuid);
    const u4x = user(u4Uuid, 'Мария Зелёная', dBim, u1Uuid);
    const u5x = user(u5Uuid, 'Пётр Синий', dGr, u1Uuid);
    const u6x = user(u6Uuid, 'Архивный Коллега', dArchChild, null);
    const depts: DepartmentOption[] = [
      { id: dCo, name: 'Компания', depth: 0, isActive: true, headId: null, deputyIds: [] },
      { id: dBim, name: 'BIM', depth: 1, isActive: true, headId: u1Uuid, deputyIds: [] },
      { id: dGr, name: 'Группа', depth: 2, isActive: true, headId: null, deputyIds: [] },
      { id: dArch, name: 'Архивный', depth: 1, isActive: false, headId: null, deputyIds: [] },
      {
        id: dArchChild,
        name: 'Архивный подотдел',
        depth: 2,
        isActive: true,
        headId: null,
        deputyIds: [],
      },
    ];
    const allUsers = [u1x, u2x, u3x, u4x, u5x, u6x];
    const roleMembers = new Map([
      [
        rBim,
        {
          users: [{ id: u3Uuid, displayName: 'Иван Чёрный', avatarUrl: null }],
          departments: [{ id: dBim, name: 'BIM' }],
        },
      ],
    ]);
    const richDefs = absenceFilterDefs(allUsers, depts, {
      meId: u1Uuid,
      roleMembersByRoleId: roleMembers,
    });
    const def = richDefs.find((d) => d.id === 'user')!;
    const mgr = richDefs.find((d) => d.id === 'manager')!;
    const richSubjects = buildSubjects(allUsers, [absence('a1', u1Uuid)]);
    const subU1 = richSubjects[0]!; // u1: dBim, есть отсутствие
    const subU3 = richSubjects[2]!; // u3: dCo, нет отсутствий
    const subU4 = richSubjects[3]!; // u4: dBim, нет отсутствий
    const subU5 = richSubjects[4]!; // u5: dGr (подотдел dBim), нет отсутствий
    const subU6 = richSubjects[5]!; // u6: dArchChild (под неактивным dArch), нет отсутствий

    expect(def.match(subU1, u1Uuid)).toBe(true);
    expect(def.match(richSubjects[1]!, u1Uuid)).toBe(false);
    expect(def.match(subU1, { __cond: true, op: 'empty' })).toBe(false);
    expect(def.match(subU1, { __cond: true, op: 'not_empty' })).toBe(true);
    expect(
      def.match(subU1, { __cond: true, op: 'in', value: [{ kind: 'user', id: u1Uuid }] }),
    ).toBe(true);
    expect(
      def.match(subU1, { __cond: true, op: 'not_in', value: [{ kind: 'user', id: u1Uuid }] }),
    ).toBe(false);

    // «Я» сопоставляется с `meId`, даже если у пользователя нет отсутствий.
    const defsNoAbsenceMe = absenceFilterDefs(allUsers, depts, { meId: u4Uuid });
    expect(
      defsNoAbsenceMe
        .find((d) => d.id === 'user')!
        .match(subU4, { __cond: true, op: 'in', value: [{ kind: 'me' }] }),
    ).toBe(true);
    expect(def.match(subU3, { __cond: true, op: 'in', value: [{ kind: 'me' }] })).toBe(false);

    // Отдел без подотделов: включает всех активных сотрудников отдела, включая тех, у кого нет отсутствий (u4).
    const deptOnly = {
      __cond: true as const,
      op: 'in' as const,
      value: [{ kind: 'department' as const, id: dBim, includeSubdepartments: false }],
    };
    expect(def.match(subU1, deptOnly)).toBe(true);
    expect(def.match(subU4, deptOnly)).toBe(true);
    expect(def.match(subU5, deptOnly)).toBe(false);
    expect(def.match(subU3, deptOnly)).toBe(false);

    // Отдел с подотделами: включает также u5 из подотдела `dGr`, но не включает поддерево неактивного `dArch`.
    const deptSubs = {
      __cond: true as const,
      op: 'in' as const,
      value: [{ kind: 'department' as const, id: dBim, includeSubdepartments: true }],
    };
    expect(def.match(subU1, deptSubs)).toBe(true);
    expect(def.match(subU4, deptSubs)).toBe(true);
    expect(def.match(subU5, deptSubs)).toBe(true);
    expect(
      def.match(subU6, {
        __cond: true,
        op: 'in',
        value: [{ kind: 'department', id: dCo, includeSubdepartments: true }],
      }),
    ).toBe(false);
    expect(
      def.match(subU6, {
        __cond: true,
        op: 'in',
        value: [{ kind: 'department', id: dArch, includeSubdepartments: true }],
      }),
    ).toBe(false);

    // Оператор `not_in` с отделом исключает участников отдела, а остальных (вкл. без отсутствий) оставляет.
    const deptNotIn = {
      __cond: true as const,
      op: 'not_in' as const,
      value: [{ kind: 'department' as const, id: dBim, includeSubdepartments: false }],
    };
    expect(def.match(subU4, deptNotIn)).toBe(false);
    expect(def.match(subU3, deptNotIn)).toBe(true);

    // Руководитель отдела и роль (прямые + через отдел роли), даже без отсутствий.
    expect(
      def.match(subU1, { __cond: true, op: 'in', value: [{ kind: 'department_head', id: dBim }] }),
    ).toBe(true);
    expect(
      def.match(subU4, { __cond: true, op: 'in', value: [{ kind: 'department_head', id: dBim }] }),
    ).toBe(false);
    const roleFilter = {
      __cond: true as const,
      op: 'in' as const,
      value: [{ kind: 'role' as const, id: rBim }],
    };
    expect(def.match(subU3, roleFilter)).toBe(true);
    expect(def.match(subU4, roleFilter)).toBe(true);
    expect(def.match(subU5, roleFilter)).toBe(true);

    // Поле `manager` поддерживает `me` и `department`.
    expect(mgr.match(subU4, { __cond: true, op: 'in', value: [{ kind: 'me' }] })).toBe(true);
    expect(mgr.match(subU3, { __cond: true, op: 'in', value: [{ kind: 'me' }] })).toBe(true);
    expect(mgr.match(subU1, { __cond: true, op: 'in', value: [{ kind: 'me' }] })).toBe(false);
    expect(
      mgr.match(subU4, {
        __cond: true,
        op: 'in',
        value: [{ kind: 'department', id: dBim, includeSubdepartments: false }],
      }),
    ).toBe(true);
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
    const twoPos = ['Инженер', 'Руководитель'];
    expect(pos.match(subjects[0]!, { __cond: true, op: 'in', value: twoPos })).toBe(true);
    expect(pos.match(subjects[1]!, { __cond: true, op: 'not_in', value: ['Инженер'] })).toBe(false);
    expect(pos.match(subjects[0]!, { __cond: true, op: 'eq', value: 42 })).toBe(true);

    const mgr = defOf('manager');
    const tok = [{ kind: 'user' as const, id: 'u1' }];
    expect(mgr.match(subjects[0]!, { __cond: true, op: 'empty' })).toBe(true);
    expect(mgr.match(subjects[1]!, { __cond: true, op: 'not_empty' })).toBe(true);
    expect(mgr.match(subjects[0]!, { __cond: true, op: 'not_in', value: tok })).toBe(true);
    expect(mgr.match(subjects[1]!, { __cond: true, op: 'in', value: tok })).toBe(true);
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
    expect(ABSENCE_EXCLUDE_FROM_SERVER_TREE.has('deactivated')).toBe(true);
    expect(ABSENCE_FILTER_PRESETS.some((p) => p.id === 'with-deactivated')).toBe(true);
    const deactDef = defOf('deactivated');
    const deactivatedSub = { user: { ...users[0]!, status: 'deactivated' as const }, absences: [] };
    expect(deactDef.match(subjects[0]!, 'include')).toBe(true);
    expect(deactDef.match(subjects[0]!, 'only')).toBe(false);
    expect(deactDef.match(deactivatedSub, 'only')).toBe(true);
  });
});
