import { describe, expect, it } from 'vitest';

import {
  checkDefinitionShape,
  createCustomFieldBodySchema,
  updateCustomFieldBodySchema,
} from './custom-field.schemas.js';

const CURRENCY = '30000000-0000-4000-8000-000000000001';
const DICTIONARY = '40000000-0000-4000-8000-000000000002';

describe('форма определения поля', () => {
  it('число: точность допустима, валюта — нет', () => {
    expect(checkDefinitionShape('number', { precision: 2 }, null)).toEqual([]);
    expect(checkDefinitionShape('number', { currencyId: CURRENCY }, null)[0]?.code).toBe(
      'settings_not_allowed',
    );
    expect(checkDefinitionShape('text', { precision: 2 }, null)[0]?.code).toBe(
      'precision_not_allowed',
    );
  });

  it('деньги требуют валюту, список — справочник', () => {
    expect(checkDefinitionShape('money', {}, null)[0]?.code).toBe('currency_required');
    expect(checkDefinitionShape('money', { currencyId: CURRENCY }, null)).toEqual([]);
    expect(checkDefinitionShape('enum', {}, null)[0]?.code).toBe('dictionary_required');
    expect(
      checkDefinitionShape('enum', { dictionaryId: DICTIONARY, multiple: true }, null),
    ).toEqual([]);
  });

  it('«подразделение автора» — только у подразделения', () => {
    expect(checkDefinitionShape('department', {}, { kind: 'author_department' })).toEqual([]);
    expect(checkDefinitionShape('text', {}, { kind: 'author_department' })[0]?.code).toBe(
      'default_not_allowed',
    );
  });

  it('статическое умолчание проверяется типом', () => {
    expect(checkDefinitionShape('number', { precision: 0 }, { kind: 'static', value: 5 })).toEqual(
      [],
    );
    expect(
      checkDefinitionShape('number', { precision: 0 }, { kind: 'static', value: 'пять' })[0]?.code,
    ).toBe('default_invalid');
  });

  it('тело создания: strict, чужие ключи и настройки отвергаются', () => {
    expect(
      createCustomFieldBodySchema.safeParse({
        type: 'text',
        name: '  № накладной ',
      }).data?.name,
    ).toBe('№ накладной');
    expect(
      createCustomFieldBodySchema.safeParse({
        type: 'text',
        name: 'Поле',
        extra: true,
      }).success,
    ).toBe(false);
    expect(
      createCustomFieldBodySchema.safeParse({
        type: 'text',
        name: 'Поле',
        settings: { precision: 2 },
      }).success,
    ).toBe(false);
    expect(
      createCustomFieldBodySchema.safeParse({
        type: 'money',
        name: 'Сумма',
      }).success,
    ).toBe(false);
  });

  it('обязательный при приглашении: по умолчанию false, правка принимает флаг', () => {
    const created = createCustomFieldBodySchema.parse({ type: 'text', name: 'Поле' });
    expect(created.requiredOnInvite).toBe(false);
    expect(updateCustomFieldBodySchema.safeParse({ requiredOnInvite: true }).success).toBe(true);
  });

  it('правка: пустое тело отвергается, справочник неизменен', () => {
    expect(updateCustomFieldBodySchema.safeParse({}).success).toBe(false);
    expect(updateCustomFieldBodySchema.safeParse({ name: 'Новое' }).success).toBe(true);
    expect(
      updateCustomFieldBodySchema.safeParse({ settings: { dictionaryId: DICTIONARY } }).success,
    ).toBe(false);
  });

  it('карточка сотрудника (#814): место использования в bindings, вида нет', () => {
    const created = createCustomFieldBodySchema.safeParse({
      type: 'text',
      name: 'Юридическая должность',
      bindings: { processTypeIds: [], projectTypeIds: [], nodeKindIds: [], employeeCard: true },
    });
    expect(created.success).toBe(true);
    expect(created.data?.bindings?.employeeCard).toBe(true);
    // Пустые bindings — флаг по умолчанию false; вид атрибута не отдельный.
    expect(
      createCustomFieldBodySchema.safeParse({ type: 'text', name: 'Поле' }).data?.bindings,
    ).toBeUndefined();
    // Верхнеуровневого isEmployee больше нет: strict-схема отвергает ключ.
    expect(
      createCustomFieldBodySchema.safeParse({ type: 'text', name: 'Поле', isEmployee: true })
        .success,
    ).toBe(false);
    // PATCH принимает employeeCard полной заменой набора bindings.
    expect(
      updateCustomFieldBodySchema.safeParse({
        bindings: { processTypeIds: [], projectTypeIds: [], nodeKindIds: [], employeeCard: true },
      }).success,
    ).toBe(true);
  });

  it('разрешает settings.multiple только для 9 списковых и ссылочных типов (#1748)', () => {
    expect(
      createCustomFieldBodySchema.safeParse({
        type: 'project',
        name: 'Проекты переработки',
        settings: { multiple: true },
      }).success,
    ).toBe(true);
    expect(
      createCustomFieldBodySchema.safeParse({
        type: 'text',
        name: 'Текст',
        settings: { multiple: true },
      }).success,
    ).toBe(false);
    expect(
      updateCustomFieldBodySchema.safeParse({
        settings: { multiple: false },
      }).success,
    ).toBe(true);
  });

  it('разрешает settings.filterTree только для 7 ссылочных типов и отвергает projectTypeIds (#1749)', () => {
    const ptId = '11111111-1111-4111-8111-111111111111';
    const tree = {
      kind: 'group' as const,
      logic: 'and' as const,
      items: [{ kind: 'rule' as const, field: 'type', op: 'in' as const, value: [ptId] }],
    };
    expect(
      createCustomFieldBodySchema.safeParse({
        type: 'project',
        name: 'Активные проекты',
        settings: { multiple: true, filterTree: tree },
      }).success,
    ).toBe(true);
    expect(
      createCustomFieldBodySchema.safeParse({
        type: 'text',
        name: 'Обычный текст',
        settings: { filterTree: tree },
      }).success,
    ).toBe(false);
    // Легаси settings.projectTypeIds удалён подчистую.
    expect(
      createCustomFieldBodySchema.safeParse({
        type: 'project',
        name: 'Легаси',
        settings: { projectTypeIds: [ptId] } as never,
      }).success,
    ).toBe(false);
    expect(
      updateCustomFieldBodySchema.safeParse({
        settings: { filterTree: tree },
      }).success,
    ).toBe(true);
  });
});
