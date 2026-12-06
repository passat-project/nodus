import type { DepartmentNode, UserListItem } from '@nodus/contracts';

/** Общие фикстуры тестов правой панели подразделения (#768, #883). */

export const DEPARTMENT_ID = '11111111-1111-4111-8111-111111111111';
export const HEAD_ID = '22222222-2222-4222-8222-222222222222';
export const DEPUTY_ID = '33333333-3333-4333-8333-333333333333';
export const ORPHAN_ID = '44444444-4444-4444-8444-444444444444';
export const ARCHIVED_DEPARTMENT_ID = '55555555-5555-4555-8555-555555555555';

export const person = (
  id: string,
  status: UserListItem['status'],
  overrides: Partial<UserListItem> = {},
): UserListItem => ({
  id,
  displayName: id,
  status,
  avatarUrl: null,
  positionName: null,
  departmentName: null,
  email: `${id}@test.local`,
  managerId: null,
  departmentId: null,
  positionId: null,
  ...overrides,
});

export const users: UserListItem[] = [
  person(HEAD_ID, 'active', { departmentId: DEPARTMENT_ID }),
  person(DEPUTY_ID, 'active'),
  person('member-active', 'active', { departmentId: DEPARTMENT_ID, managerId: HEAD_ID }),
  person('member-other', 'active', { departmentId: DEPARTMENT_ID }),
  person('member-dismissed', 'deactivated', { departmentId: DEPARTMENT_ID }),
  person(ORPHAN_ID, 'active'),
  person('archived-member', 'active', { departmentId: ARCHIVED_DEPARTMENT_ID }),
];

export const node: DepartmentNode = {
  id: DEPARTMENT_ID,
  name: 'BIM-отдел',
  kind: 'management',
  parentId: 'root',
  headId: HEAD_ID,
  deputyIds: [DEPUTY_ID],
  sortOrder: 0,
  isActive: true,
  headName: HEAD_ID,
  deputies: [{ id: DEPUTY_ID, displayName: DEPUTY_ID }],
  memberCount: 0,
  children: [],
};

export const activeIds = new Set([DEPARTMENT_ID]);
