import type { AuthUser, CreateUserDto } from '@nodus/contracts';

/** Общие фикстуры unit-тестов UsersService: тело создания, актор, строка
 *  карточки. Вынесено из `users.service.test.ts` (I5: файл > 300 строк). */

export const CREATE_DTO: CreateUserDto = {
  email: 'new@nodus.by',
  password: 'Start!23456789',
  lastName: 'Новый',
  firstName: 'Сотрудник',
  middleName: null,
  departmentId: null,
  positionId: null,
  legalDepartmentId: null,
  legalPositionId: null,
  roleIds: ['role-1'],
};

export const actor = (permissions: string[] = []): AuthUser => ({
  id: 'admin-1',
  email: 'a@b.by',
  displayName: 'Админ',
  permissions,
});

export function cardRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'user-1',
    email: 'new@nodus.by',
    displayName: 'Новый Сотрудник',
    status: 'active',
    lastName: 'Новый',
    firstName: 'Сотрудник',
    middleName: null,
    managerId: null,
    departmentId: null,
    positionId: null,
    legalDepartmentId: null,
    legalPositionId: null,
    mobilePhone: null,
    city: null,
    officeLocation: null,
    isRemote: false,
    workRate: null,
    gender: null,
    birthDate: null,
    hiredAt: null,
    workdayStart: null,
    avatarUrl: null,
    roles: [] as { role: { id: string; code: string; name: string } }[],
    createdAt: new Date('2026-09-02T00:00:00Z'),
    updatedAt: new Date('2026-09-02T00:00:00Z'),
    ...overrides,
  };
}

export const withRoles = (roles: { id: string; code: string; name: string }[]) =>
  cardRow({ roles: roles.map((role) => ({ role })) });
