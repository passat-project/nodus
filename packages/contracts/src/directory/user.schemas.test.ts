import { describe, expect, it } from 'vitest';

import {
  listUsersQuerySchema,
  updateMyProfileSchema,
  updateUserSchema,
  userCardSchema,
} from './user.schemas.js';

const FIELD = '10000000-0000-4000-8000-000000000001';

function card(overrides: Record<string, unknown> = {}) {
  return {
    id: '20000000-0000-4000-8000-000000000002',
    email: 'test@company.by',
    displayName: 'Тестов Тест',
    status: 'active',
    lastName: 'Тестов',
    firstName: 'Тест',
    middleName: null,
    managerId: null,
    departmentId: null,
    positionId: null,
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
    roles: [],
    customFields: {},
    createdAt: '2026-11-26T00:00:00.000Z',
    updatedAt: '2026-11-26T00:00:00.000Z',
    ...overrides,
  };
}

describe('карточка сотрудника и кастомные атрибуты (#814)', () => {
  it('customFields обязателен, ссылки — производные и опциональны', () => {
    expect(userCardSchema.safeParse(card()).success).toBe(true);
    expect(userCardSchema.safeParse(card({ customFields: { [FIELD]: 'Юрист' } })).success).toBe(
      true,
    );
    expect(
      userCardSchema.safeParse(
        card({
          customFieldRefs: [
            {
              kind: 'user',
              id: FIELD,
              name: 'Иванов',
              avatarUrl: null,
              archived: false,
            },
          ],
        }),
      ).success,
    ).toBe(true);
    const withoutFields: Record<string, unknown> = { ...card() };
    delete withoutFields.customFields;
    expect(userCardSchema.safeParse(withoutFields).success).toBe(false);
  });

  it('патч карточки принимает customFields, null — очистка', () => {
    expect(updateUserSchema.safeParse({ customFields: { [FIELD]: 'Юрист' } }).success).toBe(true);
    expect(updateUserSchema.safeParse({ customFields: { [FIELD]: null } }).success).toBe(true);
    expect(updateUserSchema.safeParse({ customFields: { [FIELD]: { amount: 1 } } }).success).toBe(
      false,
    );
  });

  it('саморедактирование принимает свои атрибуты, структура/HR — по-прежнему 400', () => {
    expect(updateMyProfileSchema.safeParse({ customFields: { [FIELD]: 'Юрист' } }).success).toBe(
      true,
    );
    expect(updateMyProfileSchema.safeParse({ customFields: { [FIELD]: null } }).success).toBe(true);
    expect(
      updateMyProfileSchema.safeParse({ customFields: { [FIELD]: { amount: 1 } } }).success,
    ).toBe(false);
    // Strict-allowlist не расширен: ставка/роли в /me не проходят.
    expect(updateMyProfileSchema.safeParse({ workRate: 0.5 }).success).toBe(false);
    expect(updateMyProfileSchema.safeParse({ roleIds: [FIELD] }).success).toBe(false);
  });

  it('listUsersQuerySchema парсит includeInactive из строки и boolean (#1873)', () => {
    expect(listUsersQuerySchema.parse({}).includeInactive).toBeUndefined();
    expect(listUsersQuerySchema.parse({ includeInactive: 'true' }).includeInactive).toBe(true);
    expect(listUsersQuerySchema.parse({ includeInactive: 'false' }).includeInactive).toBe(false);
    expect(listUsersQuerySchema.parse({ includeInactive: true }).includeInactive).toBe(true);
    expect(listUsersQuerySchema.safeParse({ includeInactive: 'yes' }).success).toBe(false);
  });
});
