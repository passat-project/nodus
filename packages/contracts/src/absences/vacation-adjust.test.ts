import { describe, expect, it } from 'vitest';

import { planVacationAdjust } from './vacation-adjust.js';

const vacation = { id: 'v1', startDate: '2026-12-01', endDate: '2026-12-14' };

describe('planVacationAdjust (#1097, ст. 171 ТК РБ)', () => {
  it('none — отпуск не трогается', () => {
    const sick = { startDate: '2026-12-05', endDate: '2026-12-07' };
    expect(planVacationAdjust('none', sick, [vacation])).toEqual([]);
  });

  it('extend: болезнь внутри отпуска — отпуск длиннее на дни болезни', () => {
    const sick = { startDate: '2026-12-05', endDate: '2026-12-07' };
    expect(planVacationAdjust('extend', sick, [vacation])).toEqual([
      { id: 'v1', endDate: '2026-12-17' },
    ]);
  });

  it('extend: болезнь закончилась позже отпуска — продление со дня после болезни', () => {
    const sick = { startDate: '2026-12-12', endDate: '2026-12-18' };
    // Внутри отпуска 3 дня болезни (12–14) → отпуск до 18 + 3 = 21 декабря.
    expect(planVacationAdjust('extend', sick, [vacation])).toEqual([
      { id: 'v1', endDate: '2026-12-21' },
    ]);
  });

  it('extend: без даты окончания больничного и без пересечения — ничего', () => {
    expect(
      planVacationAdjust('extend', { startDate: '2026-12-05', endDate: null }, [vacation]),
    ).toEqual([]);
    expect(
      planVacationAdjust('extend', { startDate: '2026-12-20', endDate: '2026-12-22' }, [vacation]),
    ).toEqual([]);
  });

  it('cut: начатый отпуск заканчивается накануне болезни', () => {
    const sick = { startDate: '2026-12-05', endDate: null };
    expect(planVacationAdjust('cut', sick, [vacation])).toEqual([
      { id: 'v1', endDate: '2026-12-04' },
    ]);
  });

  it('cut: отпуск, начавшийся в день болезни или позже, не трогается', () => {
    const sick = { startDate: '2026-12-01', endDate: '2026-12-03' };
    expect(planVacationAdjust('cut', sick, [vacation])).toEqual([]);
    const later = { id: 'v2', startDate: '2026-12-02', endDate: '2026-12-10' };
    expect(planVacationAdjust('cut', sick, [later])).toEqual([]);
  });

  it('несколько отпусков правятся независимо', () => {
    const second = { id: 'v2', startDate: '2026-12-15', endDate: '2026-12-20' };
    const sick = { startDate: '2026-12-13', endDate: '2026-12-16' };
    expect(planVacationAdjust('extend', sick, [vacation, second])).toEqual([
      { id: 'v1', endDate: '2026-12-18' },
      { id: 'v2', endDate: '2026-12-22' },
    ]);
  });
});
