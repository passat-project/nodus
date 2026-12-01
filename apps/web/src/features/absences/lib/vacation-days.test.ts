import { describe, expect, it } from 'vitest';

import { vacationDays } from './vacation-days.js';

const vacation = (startDate: string, endDate: string, status: 'planned' | 'confirmed') =>
  ({ type: 'vacation', status, startDate, endDate }) as const;

describe('vacationDays (#1097, ст. 168 ТК РБ)', () => {
  it('в графике — все отпуска года, оформлено — только подтверждённые', () => {
    const days = vacationDays(
      [
        vacation('2026-03-02', '2026-03-15', 'confirmed'),
        vacation('2026-08-03', '2026-08-12', 'planned'),
      ],
      2026,
    );
    expect(days).toEqual({ planned: 24, used: 14 });
  });

  it('отпуск через Новый год делится между годами', () => {
    const absences = [vacation('2026-12-28', '2027-01-10', 'confirmed')];
    expect(vacationDays(absences, 2026)).toEqual({ planned: 4, used: 4 });
    expect(vacationDays(absences, 2027)).toEqual({ planned: 10, used: 10 });
  });

  it('пересекающиеся записи отпуска не считаются дважды', () => {
    const days = vacationDays(
      [
        vacation('2026-07-01', '2026-07-14', 'planned'),
        vacation('2026-07-01', '2026-07-14', 'confirmed'),
        vacation('2026-07-10', '2026-07-20', 'planned'),
      ],
      2026,
    );
    expect(days).toEqual({ planned: 20, used: 14 });
  });

  it('больничный и командировка в счёт отпуска не идут', () => {
    const days = vacationDays(
      [
        { type: 'sick', status: 'confirmed', startDate: '2026-03-01', endDate: null },
        {
          type: 'business_trip',
          status: 'confirmed',
          startDate: '2026-04-01',
          endDate: '2026-04-05',
        },
      ],
      2026,
    );
    expect(days).toEqual({ planned: 0, used: 0 });
  });
});
