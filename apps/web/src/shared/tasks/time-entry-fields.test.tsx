// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ui } from '@nodus/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createTimeEntryDraft,
  EMPTY_TIME_ENTRY,
  TimeEntryFields,
  timeEntryBody,
  timeEntryError,
  timeEntryErrorMessage,
  timeEntryHasInput,
} from './time-entry-fields.js';

describe('time-entry-fields: поля Часы/Минуты и календарь (#1374)', () => {
  afterEach(cleanup);

  const now = new Date(2026, 11, 10, 14, 0); // 10.12.2026 локально

  it('собирает тело записи из часов, минут и произвольной прошлой даты', () => {
    const body = timeEntryBody(
      { hours: '2', minutes: '30', comment: ' Проверка модели ', date: '2026-11-18' },
      now,
    );
    expect(body).toEqual({
      minutes: 150,
      date: '2026-11-18',
      comment: 'Проверка модели',
    });
  });

  it('подставляет сегодняшнюю дату по умолчанию, если date пуста', () => {
    const body = timeEntryBody({ hours: '', minutes: '45', comment: '', date: '' }, now);
    expect(body).toEqual({ minutes: 45, date: '2026-12-10' });
  });

  it('отклоняет будущую дату и возвращает понятное сообщение об ошибке', () => {
    const draft = { hours: '1', minutes: '0', comment: '', date: '2026-12-11' };
    expect(timeEntryBody(draft, now)).toBeNull();
    expect(timeEntryError(draft, now)).toBe('future');
    expect(timeEntryErrorMessage(draft, now)).toBe(ui.tasks.timeFutureDate);
  });

  it('отклоняет минуты > 59 и сумму > 24 часов', () => {
    expect(timeEntryError({ hours: '1', minutes: '75', comment: '', date: '' }, now)).toBe(
      'format',
    );
    expect(timeEntryError({ hours: '24', minutes: '1', comment: '', date: '' }, now)).toBe('limit');
    expect(timeEntryBody({ hours: '24', minutes: '0', comment: '', date: '' }, now)?.minutes).toBe(
      1440,
    );
  });

  it('createTimeEntryDraft раскладывает минуты в часы и минуты для редактирования', () => {
    expect(createTimeEntryDraft({ minutes: 150, date: '2026-12-08', comment: 'Ок' })).toEqual({
      hours: '2',
      minutes: '30',
      comment: 'Ок',
      date: '2026-12-08',
    });
    expect(timeEntryHasInput(EMPTY_TIME_ENTRY)).toBe(false);
    expect(timeEntryHasInput({ ...EMPTY_TIME_ENTRY, minutes: '15' })).toBe(true);
  });

  it('вставка «1:30» в поле часов автоматически раскладывает в часы и минуты', () => {
    const onChange = vi.fn();
    render(<TimeEntryFields value={EMPTY_TIME_ENTRY} onChange={onChange} />);
    const hoursInput = screen.getByLabelText(ui.tasks.timeHoursLabel);
    fireEvent.paste(hoursInput, {
      clipboardData: { getData: () => '1:30' },
    });
    expect(onChange).toHaveBeenCalledWith({
      ...EMPTY_TIME_ENTRY,
      hours: '1',
      minutes: '30',
    });
  });
});
