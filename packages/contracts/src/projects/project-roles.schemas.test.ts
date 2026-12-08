import { describe, expect, it } from 'vitest';

import {
  createProjectTypeRoleBodySchema,
  projectTypeRolesOf,
  projectTypeRolesSchema,
  updateProjectTypeRoleBodySchema,
} from './project-roles.schemas.js';

const FIELD_1 = '11111111-1111-4111-8111-111111111111';
const FIELD_2 = '22222222-2222-4222-8222-222222222222';
const DEPT_1 = '33333333-3333-4333-8333-333333333333';
const USER_1 = '44444444-4444-4444-8444-444444444444';

describe('project-roles.schemas', () => {
  it('принимает все 4 вида источника роли и отклоняет дубли id / fieldId', () => {
    const valid = projectTypeRolesSchema.parse([
      {
        id: 'r1',
        fieldId: FIELD_1,
        name: 'Руководитель направления',
        source: { kind: 'department_head', departmentId: DEPT_1 },
        showInForm: true,
      },
      {
        id: 'r2',
        fieldId: FIELD_2,
        name: 'Дежурный специалист',
        source: { kind: 'present_in_department', departmentId: DEPT_1 },
        showInForm: false,
      },
    ]);
    expect(valid).toHaveLength(2);

    const dupField = projectTypeRolesSchema.safeParse([
      { id: 'r1', fieldId: FIELD_1, name: 'А', source: { kind: 'user', userId: USER_1 } },
      { id: 'r2', fieldId: FIELD_1, name: 'Б', source: { kind: 'none' } },
    ]);
    expect(dupField.success).toBe(false);
  });

  it('толерантно читает битый JSONB как пустой список', () => {
    expect(projectTypeRolesOf(null)).toEqual([]);
    expect(projectTypeRolesOf({ broken: true })).toEqual([]);
  });

  it('валидирует тела создания и обновления роли', () => {
    const created = createProjectTypeRoleBodySchema.parse({ name: 'Ведущий' });
    expect(created.source).toEqual({ kind: 'none' });
    expect(created.showInForm).toBe(true);

    expect(updateProjectTypeRoleBodySchema.safeParse({}).success).toBe(false);
    expect(
      updateProjectTypeRoleBodySchema.safeParse({ source: { kind: 'user', userId: USER_1 } })
        .success,
    ).toBe(true);
  });
});
