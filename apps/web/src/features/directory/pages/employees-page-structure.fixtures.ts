import type { DepartmentNode, UserListItem } from '@nodus/contracts';

/**
 * Тестовые фикстуры для проверки вкладки «Структура» страницы сотрудников (#768).
 */

/** Создаёт узел дерева подразделений для тестов структуры. */
export const makeStructureNode = (
  id: string,
  name: string,
  children: DepartmentNode[] = [],
): DepartmentNode => ({
  id,
  name,
  kind: 'management',
  parentId: null,
  headId: null,
  deputyIds: [],
  sortOrder: 0,
  isActive: true,
  headName: null,
  deputies: [],
  memberCount: 1,
  children,
});

/** Создаёт карточку сотрудника списка с минимальными полями для тестов структуры. */
export const makeStructurePerson = (
  id: string,
  displayName: string,
  overrides: Partial<UserListItem> = {},
): UserListItem => ({
  id,
  displayName,
  status: 'active',
  avatarUrl: null,
  positionName: null,
  departmentName: null,
  email: `${id}@test.local`,
  managerId: null,
  departmentId: null,
  positionId: null,
  ...overrides,
});

/** Базовый набор тестовых пользователей в подразделении BIM. */
export const STRUCTURE_TEST_USERS: UserListItem[] = [
  makeStructurePerson('me', 'Ночная Анна', { departmentId: 'bim' }),
  makeStructurePerson('other', 'Климович Александр', {
    departmentId: 'bim',
    status: 'deactivated',
  }),
];
