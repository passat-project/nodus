import { describe, expect, it } from 'vitest';

import {
  RECURRENCE_MAX_OCCURRENCES,
  expandRecurrence,
  recurrenceRuleSchema,
} from './recurrence.js';
import {
  createResourceBookingBodySchema,
  updateResourceBookingBodySchema,
} from './resource-booking.schemas.js';

describe('recurrence: чистый экспандер повторений (Europe/Minsk)', () => {
  it('разворачивает weekly по вторникам и сохраняет локальное время 09:30 в Europe/Minsk', () => {
    // 2026-12-15 — вторник, 09:30 Europe/Minsk = 06:30 UTC
    const res = expandRecurrence({
      startsAt: '2026-12-15T06:30:00.000Z',
      durationMinutes: 60,
      rule: recurrenceRuleSchema.parse({ frequency: 'weekly', byWeekday: [2], count: 4 }),
    });
    expect(res.occurrences).toHaveLength(4);
    expect(res.occurrences.map((o) => o.startsAt)).toEqual([
      '2026-12-15T06:30:00.000Z',
      '2026-12-22T06:30:00.000Z',
      '2026-12-29T06:30:00.000Z',
      '2027-01-05T06:30:00.000Z',
    ]);
    expect(res.occurrences[0]?.endsAt).toBe('2026-12-15T07:30:00.000Z');
  });

  it('weekdays пропускает субботу и воскресенье', () => {
    // 2026-12-18 — пятница
    const res = expandRecurrence({
      startsAt: '2026-12-18T07:00:00.000Z',
      durationMinutes: 30,
      rule: recurrenceRuleSchema.parse({ frequency: 'weekdays', count: 3 }),
    });
    expect(res.occurrences.map((o) => o.startsAt.slice(0, 10))).toEqual([
      '2026-12-18',
      '2026-12-21',
      '2026-12-22',
    ]);
  });

  it('monthly клэмпит 31-е число (31 янв → 28 фев → 31 мар)', () => {
    const res = expandRecurrence({
      startsAt: '2027-01-31T07:00:00.000Z',
      durationMinutes: 60,
      rule: recurrenceRuleSchema.parse({ frequency: 'monthly', count: 3 }),
    });
    expect(res.occurrences.map((o) => o.startsAt.slice(0, 10))).toEqual([
      '2027-01-31',
      '2027-02-28',
      '2027-03-31',
    ]);
  });

  it('ограничивает серию горизонтом 180 дней и потолком 100 вхождений', () => {
    const res = expandRecurrence({
      startsAt: '2026-12-15T07:00:00.000Z',
      durationMinutes: 30,
      rule: recurrenceRuleSchema.parse({ frequency: 'daily', interval: 1 }),
    });
    expect(res.occurrences).toHaveLength(RECURRENCE_MAX_OCCURRENCES);
    expect(res.horizonClipped).toBe(true);
  });

  it('поддерживает несколько дней недели и interval > 1', () => {
    // 2026-12-14 — понедельник
    const res = expandRecurrence({
      startsAt: '2026-12-14T08:00:00.000Z',
      durationMinutes: 45,
      rule: recurrenceRuleSchema.parse({
        frequency: 'weekly',
        interval: 2,
        byWeekday: [1, 3],
        count: 4,
      }),
    });
    expect(res.occurrences.map((o) => o.startsAt.slice(0, 10))).toEqual([
      '2026-12-14',
      '2026-12-16',
      '2026-12-28',
      '2026-12-30',
    ]);
  });

  it('схемы бронирования отклоняют > 50 ключей customFields и recurrence.until < startsAt', () => {
    const tooMany: Record<string, string> = {};
    for (let i = 0; i < 51; i += 1) {
      const hex = i.toString(16).padStart(12, '0');
      tooMany[`00000000-0000-4000-8000-${hex}`] = 'v';
    }
    const createTooMany = createResourceBookingBodySchema.safeParse({
      selection: { mode: 'resource', resourceId: '00000000-0000-4000-8000-000000000001' },
      startsAt: '2026-12-20T09:00:00.000Z',
      endsAt: '2026-12-20T10:00:00.000Z',
      title: 'Тест',
      customFields: tooMany,
    });
    expect(createTooMany.success).toBe(false);

    const patchTooMany = updateResourceBookingBodySchema.safeParse({
      customFields: Object.fromEntries(Object.keys(tooMany).map((k) => [k, null])),
    });
    expect(patchTooMany.success).toBe(false);

    const badUntil = createResourceBookingBodySchema.safeParse({
      selection: { mode: 'resource', resourceId: '00000000-0000-4000-8000-000000000001' },
      startsAt: '2026-12-20T09:00:00.000Z',
      endsAt: '2026-12-20T10:00:00.000Z',
      title: 'Тест',
      recurrence: { frequency: 'daily', interval: 1, until: '2026-12-19T00:00:00.000Z' },
    });
    expect(badUntil.success).toBe(false);
  });

  it('сохраняет миллисекунды startsAt и не отсекает первое вхождение серии', () => {
    const res = expandRecurrence({
      startsAt: '2026-12-20T09:15:30.482Z',
      durationMinutes: 60,
      rule: { frequency: 'daily', interval: 1, count: 2 },
    });
    expect(res.occurrences).toEqual([
      { startsAt: '2026-12-20T09:15:30.482Z', endsAt: '2026-12-20T10:15:30.482Z' },
      { startsAt: '2026-12-21T09:15:30.482Z', endsAt: '2026-12-21T10:15:30.482Z' },
    ]);
  });
});
