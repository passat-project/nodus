import { describe, expect, it } from 'vitest';
import type { UserListItem } from '@nodus/contracts';

import type { DepartmentOption } from '../../../shared/api/departments-list.js';
import { absenceFilterDefs } from './absence-filter-fields.js';
import { buildSubjects } from './timeline-rows.js';

const dept = (id: string, name: string, depth: number): DepartmentOption => ({
  id,
  name,
  depth,
  isActive: true,
  headId: null,
  deputyIds: [],
});

const departments = [dept('co', 'ПассатПроект', 0), dept('bim', 'BIM', 1), dept('gr', 'Группа', 2)];
const makeUser = (id: string, departmentId: string | null) =>
  ({
    id,
    displayName: id,
    departmentId,
    managerId: null,
    positionName: 'Инженер',
    departmentName: null,
    status: 'active',
    avatarUrl: null,
  }) as UserListItem;

/** Тесты расширенных операторов `in`/`not_in` фильтра «Подразделение» в графике отсутствий (#1917). */
describe('absenceFilterDefs — операторы in/not_in по подразделению (#1917)', () => {
  it('фильтрует строки сотрудников по `in` и `not_in` с учётом всех дочерних подразделений', () => {
    const users = [
      makeUser('u-bim', 'bim'),
      makeUser('u-gr', 'gr'),
      makeUser('u-co', 'co'),
      makeUser('u-none', null),
    ];
    const subjects = buildSubjects(users, []);
    const deptDef = absenceFilterDefs(users, departments).find((d) => d.id === 'department')!;

    expect(
      subjects
        .filter((s) => deptDef.match(s, { __cond: true, op: 'in', value: ['bim'] }))
        .map((s) => s.user.id),
    ).toEqual(['u-bim', 'u-gr']);

    expect(
      subjects
        .filter((s) => deptDef.match(s, { __cond: true, op: 'not_in', value: ['bim'] }))
        .map((s) => s.user.id),
    ).toEqual(['u-co', 'u-none']);

    expect(
      subjects
        .filter((s) => deptDef.match(s, { __cond: true, op: 'in', value: ['co'] }))
        .map((s) => s.user.id),
    ).toEqual(['u-bim', 'u-gr', 'u-co']);
  });
});
