import { describe, expect, it } from 'vitest';

import {
  absenceStatusCompactText,
  absenceStatusFullText,
  absenceStatusText,
  formatAbsenceDay,
  formatAbsencePeriod,
} from './absence-text.js';

const TODAY = '2026-12-10';

describe('formatAbsenceDay / formatAbsencePeriod (#1097)', () => {
  it('год дописывается только когда он не текущий', () => {
    expect(formatAbsenceDay('2026-12-24', TODAY)).toBe('24 декабря');
    expect(formatAbsenceDay('2027-01-10', TODAY)).toBe('10 января 2027');
  });

  it('период не повторяет месяц и год дважды', () => {
    expect(formatAbsencePeriod('2026-12-10', '2026-12-24', TODAY)).toBe('10–24 декабря');
    expect(formatAbsencePeriod('2026-11-28', '2026-12-10', TODAY)).toBe('28 ноября – 10 декабря');
    expect(formatAbsencePeriod('2026-12-28', '2027-01-10', TODAY)).toBe(
      '28 декабря 2026 – 10 января 2027',
    );
    expect(formatAbsencePeriod('2027-03-01', '2027-03-14', TODAY)).toBe('1–14 марта 2027');
    expect(formatAbsencePeriod('2026-12-12', '2026-12-12', TODAY)).toBe('12 декабря');
    expect(
      formatAbsencePeriod('2026-12-12', '2026-12-12', TODAY, {
        startTime: '15:00',
        endTime: '17:00',
      }),
    ).toBe('12 декабря, 15:00–17:00');
    expect(formatAbsencePeriod('2026-12-08', null, TODAY)).toBe('с 8 декабря');
  });
});

describe('absenceStatusText: когда человек вернётся', () => {
  const active = { state: 'active', startDate: '2026-12-01' } as const;

  it('действующее: «по» — окончание включительно', () => {
    expect(absenceStatusText({ ...active, type: 'vacation', endDate: '2026-12-24' }, TODAY)).toBe(
      'В отпуске по 24 декабря',
    );
    expect(
      absenceStatusText({ ...active, type: 'business_trip', endDate: '2027-01-05' }, TODAY),
    ).toBe('В командировке по 5 января 2027');
  });

  it('последний день, частичный день и открытый период', () => {
    expect(absenceStatusText({ ...active, type: 'day_off', endDate: TODAY }, TODAY)).toBe(
      'В отгуле сегодня',
    );
    const partial = {
      state: 'active' as const,
      type: 'day_off' as const,
      startDate: TODAY,
      endDate: TODAY,
      startTime: '15:00',
      endTime: '17:00',
    };
    expect(absenceStatusText(partial, TODAY)).toBe('В отгуле сегодня, 15:00–17:00');
    expect(absenceStatusCompactText(partial, TODAY)).toBe('15:00–17:00');
    expect(absenceStatusText({ ...active, type: 'sick', endDate: null }, TODAY)).toBe(
      'На больничном с 1 декабря',
    );
  });

  it('предстоящее называется причиной в именительном падеже', () => {
    const upcoming = { state: 'upcoming', type: 'vacation' } as const;
    expect(
      absenceStatusText({ ...upcoming, startDate: '2026-12-14', endDate: '2026-12-27' }, TODAY),
    ).toBe('Отпуск с 14 по 27 декабря');
    expect(
      absenceStatusText({ ...upcoming, startDate: '2026-12-28', endDate: '2027-01-10' }, TODAY),
    ).toBe('Отпуск с 28 декабря 2026 по 10 января 2027');
    expect(
      absenceStatusText(
        { state: 'upcoming', type: 'day_off', startDate: '2026-12-12', endDate: '2026-12-12' },
        TODAY,
      ),
    ).toBe('Отгул 12 декабря');
  });
});

describe('absenceStatusFullText: строка карточки сотрудника', () => {
  it('называет весь период', () => {
    const vacation = { state: 'active', type: 'vacation' } as const;
    expect(
      absenceStatusFullText({ ...vacation, startDate: '2026-12-01', endDate: '2026-12-24' }, TODAY),
    ).toBe('В отпуске с 1 по 24 декабря');
    expect(
      absenceStatusFullText(
        { state: 'active', type: 'sick', startDate: '2026-12-08', endDate: null },
        TODAY,
      ),
    ).toBe('На больничном с 8 декабря');
    expect(
      absenceStatusFullText(
        { state: 'active', type: 'day_off', startDate: TODAY, endDate: TODAY },
        TODAY,
      ),
    ).toBe('В отгуле сегодня');
  });
});
