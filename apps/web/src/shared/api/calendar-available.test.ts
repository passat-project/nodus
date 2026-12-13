import { describe, expect, it } from 'vitest';

import { calendarAvailableForModules } from './calendar-available.js';

describe('calendar-available: проверка фичефлага calendar', () => {
  it('возвращает true при включённом флаге calendar и false без него', () => {
    expect(calendarAvailableForModules(['tasks', 'calendar'])).toBe(true);
    expect(calendarAvailableForModules(['tasks'])).toBe(false);
    expect(calendarAvailableForModules(undefined)).toBe(false);
  });
});
