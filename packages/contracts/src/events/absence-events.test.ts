import { describe, expect, it } from 'vitest';

import { ABSENCE_EVENTS, type AbsenceEventType } from './absence-events.js';

describe('события отсутствий (#1097)', () => {
  it('имена стабильны: на них подписаны gateway и веб', () => {
    expect(ABSENCE_EVENTS.CREATED).toBe('absence.created');
    expect(ABSENCE_EVENTS.UPDATED).toBe('absence.updated');
    expect(ABSENCE_EVENTS.DELETED).toBe('absence.deleted');
    const all: AbsenceEventType[] = Object.values(ABSENCE_EVENTS);
    expect(new Set(all).size).toBe(3);
  });
});
