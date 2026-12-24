import { describe, expect, it } from 'vitest';

import {
  tableViewPrefsSchema,
  VIEW_FIELD_MAX_WIDTH,
  VIEW_FIELD_MIN_WIDTH,
  viewFieldPrefsSchema,
} from './view-preset.schemas.js';

/** Технические границы ширины колонки в `viewFieldPrefsSchema` (#1490, #1764, #1836):
 *  вмещает ручное расширение под длинные названия до `VIEW_FIELD_MAX_WIDTH` (1600px)
 *  и отсекает дробные/выходящие за пределы значения. */
describe('viewFieldPrefsSchema', () => {
  it('принимает целые ширины в пределах VIEW_FIELD_MIN_WIDTH..VIEW_FIELD_MAX_WIDTH', () => {
    expect(VIEW_FIELD_MAX_WIDTH).toBe(1600);
    expect(
      viewFieldPrefsSchema.safeParse({ visible: true, width: VIEW_FIELD_MIN_WIDTH }).success,
    ).toBe(true);
    expect(viewFieldPrefsSchema.safeParse({ visible: true, width: 900 }).success).toBe(true);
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

  it('валидирует pinned в viewFieldPrefsSchema и tableViewPrefsSchema', () => {
    expect(viewFieldPrefsSchema.safeParse({ visible: true, pinned: true }).success).toBe(true);
    expect(viewFieldPrefsSchema.safeParse({ visible: true, pinned: 'left' }).success).toBe(false);
    expect(tableViewPrefsSchema.safeParse({}).success).toBe(true);
    expect(tableViewPrefsSchema.safeParse({ wrapText: true }).success).toBe(true);
    expect(tableViewPrefsSchema.safeParse({ wrapText: 'yes' }).success).toBe(false);
  });
});
