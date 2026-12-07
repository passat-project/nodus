import { describe, expect, it } from 'vitest';

import { checkCreationForm, minDateAllowed, type CreationForm } from './creation-form.js';

const DATE_ID = '11111111-1111-4111-8111-111111111111';
const TEXT_ID = '22222222-2222-4222-8222-222222222222';
const cf = (id: string) => `cf.${id}` as const;

describe('minDateAllowed и checkCreationForm для minDate (#437)', () => {
  const definitions = [
    { id: DATE_ID, type: 'date' as const, settings: {} },
    { id: TEXT_ID, type: 'text' as const, settings: {} },
  ];

  it('minDateAllowed допускает deadline и date/datetime атрибуты, отклоняет остальные', () => {
    expect(minDateAllowed('deadline', definitions)).toBe(true);
    expect(minDateAllowed(cf(DATE_ID), definitions)).toBe(true);
    expect(minDateAllowed(cf(TEXT_ID), definitions)).toBe(false);
    expect(minDateAllowed('description', definitions)).toBe(false);
    expect(minDateAllowed(cf('33333333-3333-4333-8333-333333333333'), definitions)).toBe(false);
  });

  it('checkCreationForm пропускает minDate=today на поле даты и ругается на текстовое поле', () => {
    const validForm: CreationForm = {
      fields: [{ key: cf(DATE_ID), label: null, required: true, preset: null, minDate: 'today' }],
      chips: [],
    };
    const invalidForm: CreationForm = {
      fields: [{ key: cf(TEXT_ID), label: null, required: false, preset: null, minDate: 'today' }],
      chips: [],
    };
    const facts = {
      category: 'task' as const,
      customFields: {
        active: new Set([DATE_ID, TEXT_ID]),
        inType: new Set([DATE_ID, TEXT_ID]),
        archived: new Set<string>(),
      },
      definitions,
    };
    expect(checkCreationForm(validForm, facts)).toEqual([]);
    expect(
      checkCreationForm(invalidForm, facts).some((p) => p.code === 'creation_min_date_not_allowed'),
    ).toBe(true);
  });
});
