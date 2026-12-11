import { describe, expect, it } from 'vitest';

import {
  COUNTER_THRESHOLDS,
  staleThresholdCutoff,
  workdayDeadlineCutoff,
} from './counter-thresholds.js';

describe('COUNTER_THRESHOLDS и расчёт границ сроков (#1416)', () => {
  it('в пятницу считает границей конец понедельника по поясу компании (Europe/Minsk)', () => {
    // 2026-12-11 — пятница, 10:00 по Минску (07:00 UTC).
    const friday = new Date('2026-12-11T07:00:00.000Z');
    const cutoff = workdayDeadlineCutoff(friday, COUNTER_THRESHOLDS.TASK_DEADLINE_SOON_HOURS);
    expect(cutoff.dateIso).toBe('2026-12-14');
    // 2026-12-14 23:59:59.999 в UTC+3 = 2026-12-14T20:59:59.999Z.
    expect(cutoff.endUtc.toISOString()).toBe('2026-12-14T20:59:59.999Z');
  });

  it('в будний день (понедельник) считает границей конец вторника', () => {
    const monday = new Date('2026-12-14T08:00:00.000Z');
    const cutoff = workdayDeadlineCutoff(monday, 24);
    expect(cutoff.dateIso).toBe('2026-12-15');
    expect(cutoff.endUtc.toISOString()).toBe('2026-12-15T20:59:59.999Z');
  });

  it('в субботу и воскресенье считает границей конец понедельника', () => {
    const saturday = new Date('2026-12-12T10:00:00.000Z');
    const sunday = new Date('2026-12-13T10:00:00.000Z');
    expect(workdayDeadlineCutoff(saturday, 24).dateIso).toBe('2026-12-14');
    expect(workdayDeadlineCutoff(sunday, 24).dateIso).toBe('2026-12-14');
  });

  it('staleThresholdCutoff сдвигает момент ровно на заданное число часов назад', () => {
    const now = new Date('2026-12-11T12:00:00.000Z');
    expect(staleThresholdCutoff(now, COUNTER_THRESHOLDS.LETTER_NEW_STALE_HOURS).toISOString()).toBe(
      '2026-12-10T12:00:00.000Z',
    );
  });
});
