import { describe, expect, it, vi } from 'vitest';
import type { Absence, AuthUser } from '@nodus/contracts';

import { extractExplicitPositiveUserIds, filterMaskedAbsences } from './absence-filter.helper.js';

const FORMER_UUID = '00000000-0000-4000-8000-000000000999';
const SECOND_UUID = '00000000-0000-4000-8000-000000000888';
const THIRD_UUID = '00000000-0000-4000-8000-000000000777';
const FOURTH_UUID = '00000000-0000-4000-8000-000000000666';
const DEPT_ROOT = '00000000-0000-4000-8000-00000000d001';
const DEPT_CHILD = '00000000-0000-4000-8000-00000000d002';
const DEPT_OTHER = '00000000-0000-4000-8000-00000000d003';

const ACTOR: AuthUser = {
  id: FORMER_UUID,
  email: 'hr@nodus.test',
  displayName: 'Кадровик',
  permissions: [],
};

const makeAbsence = (id: string, userId: string): Absence =>
  ({
    id,
    userId,
    type: 'vacation',
    status: 'confirmed',
    startDate: '2026-12-10',
    endDate: '2026-12-15',
  }) as Absence;

describe('extractExplicitPositiveUserIds (#1873)', () => {
  it('извлекает валидные UUID из eq/in (строка и actor-токен) и отсекает не-UUID до БД', () => {
    const ids = extractExplicitPositiveUserIds([
      {
        kind: 'group',
        logic: 'and',
        items: [
          {
            kind: 'rule',
            field: 'user',
            op: 'in',
            value: [
              { kind: 'user', id: FORMER_UUID },
              { kind: 'user', id: 'bad-id' },
              SECOND_UUID,
              'not-a-uuid',
            ],
          },
          { kind: 'rule', field: 'user', op: 'ne', value: THIRD_UUID },
        ],
      },
    ]);
    expect(ids).toEqual([FORMER_UUID, SECOND_UUID]);

    expect(
      extractExplicitPositiveUserIds([
        {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'user', op: 'eq', value: 'not-a-uuid' }],
        },
      ]),
    ).toEqual([]);
  });
});

describe('filterMaskedAbsences — иерархия подразделений и in/not_in (#1917)', () => {
  it('включает отсутствия дочерних отделов при выборе родителя и дедуплицирует запросы предков по отделу', async () => {
    const items = [
      makeAbsence('a-child-1', FORMER_UUID),
      makeAbsence('a-child-2', SECOND_UUID),
      makeAbsence('a-other', THIRD_UUID),
      makeAbsence('a-none', FOURTH_UUID),
    ];
    const departmentAncestorIds = vi.fn(async (userId: string) => {
      if (userId === FORMER_UUID || userId === SECOND_UUID) return [DEPT_CHILD, DEPT_ROOT];
      if (userId === THIRD_UUID) return [DEPT_OTHER];
      return [];
    });
    const org = {
      departmentsOf: vi.fn(
        async () =>
          new Map<string, string | null>([
            [FORMER_UUID, DEPT_CHILD],
            [SECOND_UUID, DEPT_CHILD],
            [THIRD_UUID, DEPT_OTHER],
            [FOURTH_UUID, null],
          ]),
      ),
      departmentAncestorIds,
    };

    // Выбор родительского подразделения (`eq: DEPT_ROOT`) включает обоих сотрудников дочернего отдела.
    const byRoot = await filterMaskedAbsences({
      items,
      actor: ACTOR,
      filterTree: {
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'department', op: 'eq', value: DEPT_ROOT }],
      },
      org: org as never,
    });
    expect(byRoot.map((a) => a.id)).toEqual(['a-child-1', 'a-child-2']);
    // 2 уникальных отдела (DEPT_CHILD и DEPT_OTHER) → ровно 2 вызова departmentAncestorIds (без N+1 по людям).
    // Для DEPT_CHILD детерминированно выбирается наименьший UUID (SECOND_UUID < FORMER_UUID).
    expect(departmentAncestorIds).toHaveBeenCalledTimes(2);
    expect(departmentAncestorIds).toHaveBeenCalledWith(SECOND_UUID);
    expect(departmentAncestorIds).not.toHaveBeenCalledWith(FORMER_UUID);

    // Оператор `in` по [DEPT_ROOT, DEPT_OTHER] возвращает все три отдела.
    const byIn = await filterMaskedAbsences({
      items,
      actor: ACTOR,
      filterTree: {
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'department', op: 'in', value: [DEPT_ROOT, DEPT_OTHER] }],
      },
      org: org as never,
    });
    expect(byIn.map((a) => a.id)).toEqual(['a-child-1', 'a-child-2', 'a-other']);

    // Оператор `not_in` по [DEPT_ROOT] исключает дочерний отдел и оставляет чужой отдел + без отдела.
    const byNotIn = await filterMaskedAbsences({
      items,
      actor: ACTOR,
      filterTree: {
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'department', op: 'not_in', value: [DEPT_ROOT] }],
      },
      org: org as never,
    });
    expect(byNotIn.map((a) => a.id)).toEqual(['a-other', 'a-none']);

    // Операторы `empty` и `not_empty` работают на массиве `departmentIds`.
    const byEmpty = await filterMaskedAbsences({
      items,
      actor: ACTOR,
      filterTree: {
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'department', op: 'empty' }],
      },
      org: org as never,
    });
    expect(byEmpty.map((a) => a.id)).toEqual(['a-none']);
  });
});
