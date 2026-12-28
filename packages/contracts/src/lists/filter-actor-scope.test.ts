import { describe, expect, it } from 'vitest';

import { filterTreeTargetsOtherActors } from './filter-actor-scope.js';

const ME = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const DEPT = '00000000-0000-4000-8000-000000000010';
const ROLE = '00000000-0000-4000-8000-000000000020';

describe('filterTreeTargetsOtherActors (#1962)', () => {
  it('возвращает false для пустого дерева, не-акторных полей и выбора только себя', () => {
    expect(filterTreeTargetsOtherActors(null, ME)).toBe(false);
    expect(
      filterTreeTargetsOtherActors(
        {
          kind: 'group',
          logic: 'and',
          items: [
            { kind: 'rule', field: 'stage', op: 'in', value: [DEPT] },
            { kind: 'rule', field: 'assignee', op: 'in', value: [{ kind: 'me' }] },
            { kind: 'rule', field: 'creator', op: 'in', value: [{ kind: 'user', id: ME }] },
          ],
        },
        ME,
      ),
    ).toBe(false);
  });

  it('возвращает false для отрицания и проверок заполненности', () => {
    expect(
      filterTreeTargetsOtherActors(
        {
          kind: 'group',
          logic: 'and',
          items: [
            { kind: 'rule', field: 'assignee', op: 'not_in', value: [{ kind: 'user', id: OTHER }] },
            { kind: 'rule', field: 'coexecutor', op: 'empty' },
          ],
        },
        ME,
      ),
    ).toBe(false);
  });

  it('возвращает true при выборе другого пользователя, отдела или роли в корне и вложенной группе', () => {
    expect(
      filterTreeTargetsOtherActors(
        {
          kind: 'group',
          logic: 'and',
          items: [
            {
              kind: 'group',
              logic: 'or',
              items: [
                {
                  kind: 'rule',
                  field: 'assignee',
                  op: 'in',
                  value: [
                    { kind: 'user', id: ME },
                    { kind: 'user', id: OTHER },
                  ],
                },
              ],
            },
          ],
        },
        ME,
      ),
    ).toBe(true);

    expect(
      filterTreeTargetsOtherActors(
        {
          kind: 'group',
          logic: 'and',
          items: [
            {
              kind: 'rule',
              field: 'coexecutor',
              op: 'in',
              value: [{ kind: 'department', id: DEPT, includeSubdepartments: true }],
            },
          ],
        },
        ME,
      ),
    ).toBe(true);

    expect(
      filterTreeTargetsOtherActors(
        {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'observer', op: 'eq', value: { kind: 'role', id: ROLE } }],
        },
        ME,
      ),
    ).toBe(true);

    // Строковые UUID (без обёртки ActorToken): 'me' и свой ID дают false, чужой ID — true.
    expect(
      filterTreeTargetsOtherActors(
        {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'assignee', op: 'eq', value: 'me' }],
        },
        ME,
      ),
    ).toBe(false);
    expect(
      filterTreeTargetsOtherActors(
        {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'assignee', op: 'eq', value: OTHER }],
        },
        ME,
      ),
    ).toBe(true);
  });
});
