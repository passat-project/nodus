import { describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import {
  EMPTY_DRAFT,
  createWorkCalendarDraftActions,
  formatRuDateWithWeekday,
  hasIncompleteDraftRows,
  isoToLocalDate,
  localDateToIso,
  serializeWorkCalendarDays,
  validateWorkCalendarDraft,
  type YearDraftState,
} from './work-calendar-draft.js';

const t = ui.calendar.workCalendar;

describe('work-calendar-draft (#2061)', () => {
  it('конвертирует даты YYYY-MM-DD ↔ Date и форматирует русскую дату с днём недели', () => {
    const dt = isoToLocalDate('2026-04-20');
    expect(dt).not.toBeNull();
    expect(localDateToIso(dt)).toBe('2026-04-20');
    expect(isoToLocalDate('bad')).toBeNull();
    expect(localDateToIso(null)).toBe('');
    expect(formatRuDateWithWeekday('2026-04-20')).toBe('20.04.2026 (Пн)');
    expect(formatRuDateWithWeekday('bad')).toBe('bad');
  });

  it('валидирует пустые даты, чужой год, дубли и совпадение дат переноса', () => {
    expect(
      validateWorkCalendarDraft(2026, [{ id: '1', date: '', name: '', recurring: false }], []),
    ).toBe(t.validationDateRequired);
    expect(
      validateWorkCalendarDraft(
        2026,
        [{ id: '1', date: '2027-01-01', name: '', recurring: false }],
        [],
      ),
    ).toBe(t.validationWrongYear(2026));
    expect(
      validateWorkCalendarDraft(
        2026,
        [
          { id: '1', date: '2026-05-01', name: 'A', recurring: false },
          { id: '2', date: '2026-05-01', name: 'B', recurring: false },
        ],
        [],
      ),
    ).toBe(t.validationDuplicateDate('2026-05-01'));
    expect(
      validateWorkCalendarDraft(2026, [], [{ id: 't1', offDate: '', workDate: '', name: '' }]),
    ).toBe(t.validationDateRequired);
    expect(
      validateWorkCalendarDraft(
        2026,
        [],
        [{ id: 't1', offDate: '2026-04-20', workDate: '2026-04-20', name: '' }],
      ),
    ).toBe(t.validationSameTransferDate);
    expect(
      validateWorkCalendarDraft(
        2026,
        [],
        [{ id: 't1', offDate: '2027-04-20', workDate: '2026-04-25', name: '' }],
      ),
    ).toBe(t.validationWrongYear(2026));
    expect(
      validateWorkCalendarDraft(
        2026,
        [],
        [{ id: 't1', offDate: '2026-04-20', workDate: '2027-04-25', name: '' }],
      ),
    ).toBe(t.validationWrongYear(2026));
    expect(
      validateWorkCalendarDraft(
        2026,
        [{ id: 'h1', date: '2026-01-01', name: 'НГ', recurring: true }],
        [{ id: 't1', offDate: '2026-04-20', workDate: '2026-04-25', name: 'Перенос' }],
      ),
    ).toBeNull();
  });

  it('hasIncompleteDraftRows, serializeWorkCalendarDays и createWorkCalendarDraftActions корректно мутируют черновик', () => {
    let state: YearDraftState = { ...EMPTY_DRAFT, year: 2026 };
    let seq = 1;
    const actions = createWorkCalendarDraftActions(
      (updater) => {
        state = updater(state);
      },
      () => seq++,
    );

    actions.onAddHoliday();
    expect(state.touched).toBe(true);
    expect(hasIncompleteDraftRows(state.holidays, state.transfers)).toBe(true);
    const hId = state.holidays[0]!.id;
    actions.onUpdateHoliday(hId, { date: '2026-06-15', name: 'День', recurring: true });
    expect(hasIncompleteDraftRows(state.holidays, state.transfers)).toBe(false);
    expect(serializeWorkCalendarDays(state.holidays, state.transfers)).toContain('2026-06-15');
    actions.onRemoveHoliday(hId);
    expect(state.holidays).toHaveLength(0);

    actions.onAddTransfer();
    expect(hasIncompleteDraftRows(state.holidays, state.transfers)).toBe(true);
    const tId = state.transfers[0]!.id;
    actions.onUpdateTransfer(tId, { offDate: '2026-04-20', workDate: '2026-04-25', name: 'П' });
    expect(hasIncompleteDraftRows(state.holidays, state.transfers)).toBe(false);
    actions.onRemoveTransfer(tId);
    expect(state.transfers).toHaveLength(0);

    const noop = vi.fn();
    expect(noop).not.toHaveBeenCalled();
  });
});
