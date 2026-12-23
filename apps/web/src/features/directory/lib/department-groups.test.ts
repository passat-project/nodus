import { describe, expect, it } from 'vitest';
import type { DepartmentNode, UserListItem } from '@nodus/contracts';

import { structurePanelGroups } from './department-groups.js';

const DEPARTMENT_ID = 'dept-1';
const HEAD_ID = 'head-1';
const DEPUTY_ID = 'deputy-1';

const node: DepartmentNode = {
  id: DEPARTMENT_ID,
  name: 'BIM-отдел',
  kind: 'management',
  parentId: null,
  headId: HEAD_ID,
  deputyIds: [DEPUTY_ID],
  sortOrder: 0,
  isActive: true,
  headName: HEAD_ID,
  deputies: [{ id: DEPUTY_ID, displayName: DEPUTY_ID }],
  memberCount: 0,
  children: [],
};

const person = (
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

const users = [
  person(HEAD_ID, 'active', { departmentId: DEPARTMENT_ID }),
  person(DEPUTY_ID, 'active'),
  person('member', 'active', { departmentId: DEPARTMENT_ID, positionName: 'Инженер' }),
  person('dismissed', 'deactivated', { departmentId: DEPARTMENT_ID }),
  person('orphan', 'active'),
  person('archived', 'active', { departmentId: 'archived-dept' }),
];
const activeIds = new Set([DEPARTMENT_ID]);

describe('группы панели подразделения (#768, вердикт 03.12.2026)', () => {
  it('руководитель, заместители и подчинённые — отдельные группы, без дублей', () => {
    const groups = structurePanelGroups(node, users, {
      mainCard: false,
      activeDepartmentIds: activeIds,
    });
    expect(groups.head?.id).toBe(HEAD_ID);
    expect(groups.deputies.map((user) => user.id)).toEqual([DEPUTY_ID]);
    expect(groups.subordinates.map((user) => user.id)).toEqual(['member']);
  });

  it('главная карточка добавляет без подразделения и с архивным', () => {
    const groups = structurePanelGroups(node, users, {
      mainCard: true,
      activeDepartmentIds: activeIds,
    });
    expect(groups.subordinates.map((user) => user.id)).toEqual(['member', 'orphan', 'archived']);
  });

  it('поиск фильтрует все три группы по ФИО и должности', () => {
    const groups = structurePanelGroups(node, users, {
      mainCard: true,
      activeDepartmentIds: activeIds,
      query: 'инженер',
    });
    expect(groups.head).toBeNull();
    expect(groups.deputies).toEqual([]);
    expect(groups.subordinates.map((user) => user.id)).toEqual(['member']);
  });

  it('повтор id зама и руководитель в списке замов не плодят строк', () => {
    const groups = structurePanelGroups(
      { ...node, deputyIds: [DEPUTY_ID, DEPUTY_ID, HEAD_ID] },
      users,
      { mainCard: false, activeDepartmentIds: activeIds },
    );
    expect(groups.head?.id).toBe(HEAD_ID);
    expect(groups.deputies.map((user) => user.id)).toEqual([DEPUTY_ID]);
  });

  it('уволенный руководитель группу не показывает', () => {
    const withoutHead = users.map((user) =>
      user.id === HEAD_ID ? { ...user, status: 'deactivated' as const } : user,
    );
    const groups = structurePanelGroups(node, withoutHead, {
      mainCard: false,
      activeDepartmentIds: activeIds,
    });
    expect(groups.head).toBeNull();
    expect(groups.deputies.map((user) => user.id)).toEqual([DEPUTY_ID]);
  });

  it('поиск поддерживает автосмену раскладки при пустом прямом результате', () => {
    // «by;tyth» → «инженер»
    const groups = structurePanelGroups(node, users, {
      mainCard: true,
      activeDepartmentIds: activeIds,
      query: 'by;tyth',
    });
    expect(groups.head).toBeNull();
    expect(groups.deputies).toEqual([]);
    expect(groups.subordinates.map((user) => user.id)).toEqual(['member']);
  });
});
