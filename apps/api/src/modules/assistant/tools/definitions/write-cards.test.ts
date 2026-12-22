import { describe, expect, it } from 'vitest';

import { formValues } from './write-cards.js';

/** Поля окна действия: длинные значения не режутся заранее (#1701). */

describe('formValues (#1701)', () => {
  it('длинное значение поля не обрезается до 400 знаков', () => {
    const long = 'о'.repeat(700);
    expect(formValues({ fields: { comment: long } })).toBe(`comment: ${long}`);
  });
});
