import { describe, expect, it } from 'vitest';

import {
  ABSENCE_AUDIENCE_EVENTS,
  ABSENCE_BROADCAST_EVENTS,
  ABSENCE_EVENTS,
  type AbsenceEventType,
} from './absence-events.js';

describe('события отсутствий (#1097, #1485)', () => {
  it('имена стабильны: на них подписаны gateway, notifications и веб', () => {
    expect(ABSENCE_EVENTS.CREATED).toBe('absence.created');
    expect(ABSENCE_EVENTS.UPDATED).toBe('absence.updated');
    expect(ABSENCE_EVENTS.DELETED).toBe('absence.deleted');
    expect(ABSENCE_EVENTS.SETTINGS_UPDATED).toBe('absence.settings_updated');
    expect(ABSENCE_EVENTS.COUNTERS_CHANGED).toBe('absence.counters_changed');
    expect(ABSENCE_EVENTS.REQUESTED).toBe('absence.requested');
    expect(ABSENCE_EVENTS.REQUESTED_URGENT).toBe('absence.requested_urgent');
    expect(ABSENCE_EVENTS.APPROVED).toBe('absence.approved');
    expect(ABSENCE_EVENTS.REJECTED).toBe('absence.rejected');
    expect(ABSENCE_EVENTS.REMINDER).toBe('absence.reminder');
    const all: AbsenceEventType[] = Object.values(ABSENCE_EVENTS);
    expect(new Set(all).size).toBe(10);
    expect(ABSENCE_BROADCAST_EVENTS).toHaveLength(4);
    expect(ABSENCE_AUDIENCE_EVENTS).toEqual(['absence.counters_changed']);
  });
});
