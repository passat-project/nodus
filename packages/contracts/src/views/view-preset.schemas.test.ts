import { describe, expect, it } from 'vitest';

import {
  VIEW_FIELD_MAX_WIDTH,
  VIEW_FIELD_MIN_WIDTH,
  viewFieldPrefsSchema,
} from './view-preset.schemas.js';

/** Технические границы ширины колонки в `viewFieldPrefsSchema` (#1490, #1764):
 *  вмещает ручное расширение под длинные названия до `VIEW_FIELD_MAX_WIDTH`
 *  и отсекает дробные/выходящие за пределы значения. */
describe('viewFieldPrefsSchema', () => {
  it('принимает целые ширины в пределах VIEW_FIELD_MIN_WIDTH..VIEW_FIELD_MAX_WIDTH', () => {
    expect(
      viewFieldPrefsSchema.safeParse({ visible: true, width: VIEW_FIELD_MIN_WIDTH }).success,
    ).toBe(true);
    expect(viewFieldPrefsSchema.safeParse({ visible: true, width: 900 }).success).toBe(true);
    expect(viewFieldPrefsSchema.safeParse({ visible: true, width: 1600 }).success).toBe(true);
    expect(
      viewFieldPrefsSchema.safeParse({ visible: true, width: VIEW_FIELD_MAX_WIDTH }).success,
    ).toBe(true);
  });

  it('отклоняет дробные и выходящие за границы ширины', () => {
    expect(viewFieldPrefsSchema.safeParse({ visible: true, width: 120.5 }).success).toBe(false);
    expect(
      viewFieldPrefsSchema.safeParse({ visible: true, width: VIEW_FIELD_MAX_WIDTH + 1 }).success,
    ).toBe(false);
    expect(
      viewFieldPrefsSchema.safeParse({ visible: true, width: VIEW_FIELD_MIN_WIDTH - 1 }).success,
    ).toBe(false);
  });
});
