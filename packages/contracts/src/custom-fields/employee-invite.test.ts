import { describe, expect, it } from 'vitest';

import {
  missingOnInviteDetailsSchema,
  missingRequiredOnInvite,
  requiredOnInviteFields,
} from './employee-invite.js';

const FIELD = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

function field(overrides: {
  id?: string;
  name?: string;
  requiredOnInvite?: boolean;
  employeeCard?: boolean;
}) {
  return {
    id: overrides.id ?? FIELD,
    name: overrides.name ?? 'Юридическая должность',
    requiredOnInvite: overrides.requiredOnInvite,
    bindings: {
      processTypeIds: [],
      projectTypeIds: [],
      nodeKindIds: [],
      registryIds: [],
      resourceTypeIds: [],
      employeeCard: overrides.employeeCard ?? true,
    },
  };
}

describe('обязательные атрибуты приглашения (#815)', () => {
  it('в обязательные попадает только флаг + карточка сотрудника', () => {
    const required = field({ requiredOnInvite: true });
    const notRequired = field({ id: OTHER, requiredOnInvite: false });
    const noCard = field({ id: OTHER, requiredOnInvite: true, employeeCard: false });

    expect(requiredOnInviteFields([required, notRequired, noCard])).toEqual([required]);
  });

  it('не заполнено — пустое значение (нет ключа, пробелы, дефис-маркер, [], false); 0 и строка заполняют', () => {
    const required = field({ requiredOnInvite: true });

    expect(missingRequiredOnInvite([required], {})).toEqual([required]);
    expect(missingRequiredOnInvite([required], { [FIELD]: 'Юрист' })).toEqual([]);
    expect(missingRequiredOnInvite([required], { [FIELD]: 0 })).toEqual([]);
    // Пустые строки, дефис-маркеры (которые сервер нормализует в null), пустой массив и false — «пусто».
    expect(missingRequiredOnInvite([required], { [FIELD]: '' })).toEqual([required]);
    expect(missingRequiredOnInvite([required], { [FIELD]: '   ' })).toEqual([required]);
    expect(missingRequiredOnInvite([required], { [FIELD]: '—' })).toEqual([required]);
    expect(missingRequiredOnInvite([required], { [FIELD]: '-' })).toEqual([required]);
    expect(missingRequiredOnInvite([required], { [FIELD]: [] })).toEqual([required]);
    expect(missingRequiredOnInvite([required], { [FIELD]: false })).toEqual([required]);
  });

  it('detail-схема ошибки принимает только непустой список', () => {
    expect(
      missingOnInviteDetailsSchema.safeParse({
        fields: [{ fieldId: FIELD, name: 'Юридическая должность' }],
      }).success,
    ).toBe(true);
    expect(missingOnInviteDetailsSchema.safeParse({ fields: [] }).success).toBe(false);
    expect(
      missingOnInviteDetailsSchema.safeParse({
        fields: [{ fieldId: FIELD, name: '' }],
      }).success,
    ).toBe(false);
  });
});
