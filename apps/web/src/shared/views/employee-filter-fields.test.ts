// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { UserListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { EMPLOYEE_BUILTIN_PRESETS, useEmployeeFilterDefs } from './employee-filter-fields.js';

/**
 * Реестр фильтров журнала сотрудников (#768, вердикт 17.11.2026): отдел,
 * должность, руководитель (person) и статус. Пресетов «без руководителя/без
 * отдела» нет — это принятая слепая зона.
 */

const person = (
  id: string,
  name: string,
  status: UserListItem['status'],
  overrides: Partial<UserListItem> = {},
): UserListItem => ({
  id,
  displayName: name,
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

const items: UserListItem[] = [
  person('u-1', 'Иванов Иван', 'active', {
    managerId: 'u-3',
    departmentId: 'dep-proj',
    departmentName: 'Проектный отдел',
    positionId: 'pos-gip',
    positionName: 'ГИП',
  }),
  person('u-2', 'Петров Пётр', 'deactivated', {
    managerId: 'u-3',
    departmentId: 'dep-proj',
    departmentName: 'Проектный отдел',
  }),
  person('u-3', 'Сидоров Сидор', 'active', {
    departmentId: 'dep-bim',
    departmentName: 'BIM-отдел',
    avatarUrl: '/a/u-3.webp',
  }),
];

vi.mock('../api/users-list.js', () => ({
  useUsersList: () => ({ data: { items, nextCursor: null } }),
  useActiveUsersList: () => ({ data: { items, nextCursor: null } }),
}));
vi.mock('../api/departments-list.js', () => ({
  useDepartmentsList: () => [
    {
      id: 'dep-proj',
      name: 'Проектный отдел',
      depth: 0,
      isActive: true,
      headId: null,
      deputyIds: [],
    },
    { id: 'dep-bim', name: 'BIM-отдел', depth: 0, isActive: true, headId: null, deputyIds: [] },
  ],
}));
vi.mock('../api/positions.js', () => ({
  usePositions: () => ({ data: [{ id: 'pos-gip', name: 'ГИП' }] }),
}));
vi.mock('../custom-fields/filter-defs.js', () => ({
  useCustomFieldFilterDefs: () => [],
}));

function defs() {
  return renderHook(() => useEmployeeFilterDefs()).result.current;
}

describe('useEmployeeFilterDefs (#768)', () => {
  it('поля: подразделение, должность, руководитель, статус и системные поля #1319', () => {
    expect(defs().map((def) => def.id)).toEqual([
      'department',
      'position',
      'manager',
      'status',
      'fullName',
      'email',
      'createdAt',
    ]);
    expect(defs().find((def) => def.id === 'department')?.label).toBe(ui.employees.department);
    expect(defs().find((def) => def.id === 'department')?.label).toBe('Подразделение');
  });

  it('руководитель — person-опции из уникальных managerId, без «без руководителя»', () => {
    const manager = defs().find((def) => def.id === 'manager')!;

    expect(manager.type).toBe('person');
    expect(manager.options).toEqual([
      { value: 'u-3', label: 'Сидоров Сидор', avatarUrl: '/a/u-3.webp' },
    ]);
    expect(manager.match(items[0]!, 'u-3')).toBe(true);
    expect(manager.match(items[2]!, 'u-3')).toBe(false);
  });

  it('статус: работает/уволен', () => {
    const status = defs().find((def) => def.id === 'status')!;

    expect(status.options).toEqual([
      { value: 'active', label: ui.employees.statusActive },
      { value: 'invited', label: ui.employees.statusInvited },
      { value: 'deactivated', label: ui.employees.statusDeactivated },
    ]);
    expect(status.match(items[0]!, 'active')).toBe(true);
    expect(status.match(items[1]!, 'active')).toBe(false);
    expect(status.match(items[1]!, 'deactivated')).toBe(true);
    expect(status.match(items[1]!, { __cond: true, op: 'not_empty' })).toBe(true);
    expect(status.match(items[0]!, { __cond: true, op: 'empty' })).toBe(false);
    expect(status.match(items[0]!, { __cond: true, op: 'ne', value: 'deactivated' })).toBe(true);
    expect(
      status.match(items[1]!, { __cond: true, op: 'in', value: ['deactivated', 'invited'] }),
    ).toBe(true);
    expect(status.match(items[1]!, { __cond: true, op: 'not_in', value: ['deactivated'] })).toBe(
      false,
    );
    expect(EMPLOYEE_BUILTIN_PRESETS.map((p) => p.id)).toEqual([
      'active',
      'invited',
      'deactivated',
      'all',
    ]);
  });

  it('отдел фильтрует по ID и имени отдела', () => {
    const department = defs().find((def) => def.id === 'department')!;

    expect(department.options?.map((option) => option.value)).toEqual(['dep-proj', 'dep-bim']);
    expect(department.match(items[0]!, 'dep-proj')).toBe(true);
    expect(department.match(items[0]!, 'Проектный отдел')).toBe(true);
  });
});
