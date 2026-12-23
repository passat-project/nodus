import { describe, expect, it, vi } from 'vitest';

import { EmployeeFormulaValuesProvider } from './employee-formula-values.provider.js';

/** Тест пакетного провайдера профиля сотрудника для формул (#1808 Р4). */

const U_OLYA = '10000000-0000-4000-8000-000000000001';
const U_PETYA = '10000000-0000-4000-8000-000000000002';
const CF_EMP_TAG = '30000000-0000-4000-8000-000000000001';
const DICT_ITEM_1 = '40000000-0000-4000-8000-000000000001';

describe('EmployeeFormulaValuesProvider (#1808 Р4)', () => {
  it('нормализует workRate=null/0 → 1, читает position/department/roles за 2 запроса без passwordHash', async () => {
    const findMany = vi.fn(async () => [
      {
        id: U_OLYA,
        displayName: 'Ольга Иванова',
        firstName: 'Ольга',
        lastName: 'Иванова',
        middleName: null,
        email: 'olya@example.com',
        mobilePhone: '+375291112233',
        city: 'Минск',
        officeLocation: '305',
        workdayStart: '09:00',
        gender: 'female',
        status: 'active',
        isRemote: false,
        workRate: 0.5,
        hiredAt: new Date('2025-02-01T00:00:00Z'),
        birthDate: new Date('1995-05-10T00:00:00Z'),
        departmentId: 'd-1',
        managerId: U_PETYA,
        customFields: { [CF_EMP_TAG]: DICT_ITEM_1 },
        department: { name: 'Отдел КЖ' },
        position: { name: 'Инженер' },
      },
      {
        id: U_PETYA,
        displayName: 'Пётр Петров',
        firstName: 'Пётр',
        lastName: 'Петров',
        middleName: null,
        email: 'petya@example.com',
        mobilePhone: null,
        city: null,
        officeLocation: null,
        workdayStart: null,
        gender: null,
        status: 'active',
        isRemote: true,
        workRate: null,
        hiredAt: null,
        birthDate: null,
        departmentId: null,
        managerId: null,
        customFields: {},
        department: null,
        position: null,
      },
    ]);
    const $queryRaw = vi.fn(async () => [
      { userId: U_OLYA, roleName: 'Сотрудник' },
      { userId: U_OLYA, roleName: 'Нормоконтролёр' },
    ]);
    const provider = new EmployeeFormulaValuesProvider({
      user: { findMany },
      $queryRaw,
    } as never);

    const map = await provider.loadProfiles([U_OLYA, U_PETYA, U_OLYA, 'not-a-uuid']);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect($queryRaw).toHaveBeenCalledTimes(1);
    expect(map.get(U_OLYA)?.system.workRate).toBe(0.5);
    expect(map.get(U_OLYA)?.system.hiredAt).toBe('2025-02-01');
    expect(map.get(U_OLYA)?.system.departmentName).toBe('Отдел КЖ');
    expect(map.get(U_OLYA)?.system.position).toBe('Инженер');
    expect(map.get(U_OLYA)?.system.roles).toEqual(['Сотрудник', 'Нормоконтролёр']);
    expect(map.get(U_PETYA)?.system.workRate).toBe(1);
    expect(map.get(U_PETYA)?.system.roles).toEqual([]);
  });
});
