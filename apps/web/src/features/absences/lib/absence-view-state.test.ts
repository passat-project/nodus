import { describe, expect, it } from 'vitest';

import { absenceViewSearch, parseAbsenceView } from './absence-view-state.js';

const TODAY = '2026-12-10';

describe('parseAbsenceView (#1097)', () => {
  it('по умолчанию — текущий месяц; «График отпусков» — год', () => {
    expect(parseAbsenceView({}, TODAY)).toEqual({ scale: 'month', anchor: TODAY, plan: false });
    expect(parseAbsenceView({ plan: '1' }, TODAY)).toEqual({
      scale: 'year',
      anchor: TODAY,
      plan: true,
    });
    // Явный масштаб из адреса важнее режима: год включает переключатель плана.
    expect(parseAbsenceView({ plan: '1', scale: 'week' }, TODAY).scale).toBe('week');
  });

  it('мусор в адресе не ломает вид', () => {
    expect(parseAbsenceView({ scale: 'decade', date: '2026-13-45' }, TODAY)).toEqual({
      scale: 'month',
      anchor: TODAY,
      plan: false,
    });
    expect(parseAbsenceView({ date: 2027 }, TODAY).anchor).toBe(TODAY);
    expect(parseAbsenceView({ date: '2027-03-01' }, TODAY).anchor).toBe('2027-03-01');
  });
});

describe('absenceViewSearch', () => {
  const prev = { view: 'absences', cards: 'employee:1', scale: 'year', date: '2020-01-01' };

  it('значения по умолчанию в адрес не пишутся, чужие параметры сохраняются', () => {
    expect(absenceViewSearch(prev, { scale: 'month', anchor: TODAY, plan: false }, TODAY)).toEqual({
      view: 'absences',
      cards: 'employee:1',
    });
  });

  it('другой период — датой его начала; масштаб и режим — только отличные от умолчаний', () => {
    expect(
      absenceViewSearch(prev, { scale: 'week', anchor: '2027-02-14', plan: false }, TODAY),
    ).toEqual({ view: 'absences', cards: 'employee:1', scale: 'week', date: '2027-02-08' });
    expect(absenceViewSearch({}, { scale: 'year', anchor: TODAY, plan: true }, TODAY)).toEqual({
      plan: '1',
    });
    expect(absenceViewSearch({}, { scale: 'month', anchor: TODAY, plan: true }, TODAY)).toEqual({
      scale: 'month',
      plan: '1',
    });
  });

  it('адрес разбирается обратно в тот же вид', () => {
    const view = { scale: 'week', anchor: '2027-01-04', plan: false } as const;
    expect(parseAbsenceView(absenceViewSearch({}, view, TODAY), TODAY)).toEqual(view);
  });
});
