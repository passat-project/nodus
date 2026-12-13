import { describe, expect, it } from 'vitest';

import { viewFieldPrefsSchema } from './view-preset.schemas.js';

/** Потолок ширины колонки в `viewFieldPrefsSchema` (#1490): вмещает `maxWidth: 720`
 *  с учётом `--ui-scale: 1.25` (900px) и отсекает дробные/выходящие за пределы значения. */
describe('viewFieldPrefsSchema', () => {
  it('принимает целые ширины до 1600px (включая 900px при ui-scale 1.25)', () => {
    expect(viewFieldPrefsSchema.safeParse({ visible: true, width: 900 }).success).toBe(true);
    expect(viewFieldPrefsSchema.safeParse({ visible: true, width: 1600 }).success).toBe(true);
  });

  it('отклоняет дробные и чрезмерные ширины', () => {
    expect(viewFieldPrefsSchema.safeParse({ visible: true, width: 120.5 }).success).toBe(false);
    expect(viewFieldPrefsSchema.safeParse({ visible: true, width: 1601 }).success).toBe(false);
    expect(viewFieldPrefsSchema.safeParse({ visible: true, width: 39 }).success).toBe(false);
  });
});
