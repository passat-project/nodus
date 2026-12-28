// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { TIME_ENTRY_COMMENT_MAX, ui } from '@nodus/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useAuthStore } from '../auth-store.js';
import {
  createTimeEntryDraft,
  EMPTY_TIME_ENTRY,
  resolveDraftDate,
  TimeEntryFields,
  timeEntryBody,
  timeEntryError,
  timeEntryErrorMessage,
  timeEntryHasInput,
} from './time-entry-fields.js';

describe('time-entry-fields: поля Часы/Минуты и календарь (#1374, #1967)', () => {
  afterEach(() => {
    cleanup();
    useAuthStore.setState({ user: null });
  });

  const now = new Date('2026-12-10T11:00:00.000Z'); // 10.12.2026 14:00 в Europe/Minsk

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

  it('подставляет сегодняшнюю дату по часовому поясу компании (Europe/Minsk), даже если локально уже завтра (#1967)', () => {
    // В 2026-12-28T11:00:00Z в Pacific/Kiritimati (UTC+14) уже 2026-12-29 01:00,
    // но в поясе компании Europe/Minsk (UTC+3) всё ещё 2026-12-28 14:00.
    const kiritimatiTomorrow = new Date('2026-12-28T11:00:00.000Z');
    expect(resolveDraftDate(EMPTY_TIME_ENTRY, kiritimatiTomorrow)).toBe('2026-12-28');
    expect(
      timeEntryBody({ hours: '', minutes: '45', comment: '', date: '' }, kiritimatiTomorrow),
    ).toEqual({ minutes: 45, date: '2026-12-28' });
    // Дата 2026-12-29 считается будущей относительно Europe/Minsk.
    expect(
      timeEntryError(
        { hours: '1', minutes: '0', comment: '', date: '2026-12-29' },
        kiritimatiTomorrow,
      ),
    ).toBe('future');
    // Профильный часовой пояс компании из auth-store переопределяет дефолт.
    useAuthStore.setState({ user: { id: 'u1', companyTimezone: 'UTC' } as never });
    expect(resolveDraftDate(EMPTY_TIME_ENTRY, new Date('2026-12-28T22:30:00.000Z'))).toBe(
      '2026-12-28',
    );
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

  it('отклоняет комментарий длиннее 500 символов и подсвечивает только поле комментария (#1967)', () => {
    const tooLong = 'а'.repeat(TIME_ENTRY_COMMENT_MAX + 1);
    const draft = { hours: '1', minutes: '0', comment: tooLong, date: '' };
    expect(timeEntryBody(draft, now)).toBeNull();
    expect(timeEntryError(draft, now)).toBe('comment');
    expect(timeEntryErrorMessage(draft, now)).toBe(ui.tasks.timeCommentTooLong);

    render(
      <TimeEntryFields
        value={draft}
        onChange={vi.fn()}
        error={timeEntryErrorMessage(draft, now)}
      />,
    );
    const commentInput = screen.getByLabelText(ui.tasks.timeComment) as HTMLInputElement;
    const hoursInput = screen.getByLabelText(ui.tasks.timeHoursLabel);
    expect(commentInput.maxLength).toBe(TIME_ENTRY_COMMENT_MAX);
    expect(commentInput.getAttribute('aria-invalid')).toBe('true');
    expect(hoursInput.getAttribute('aria-invalid')).toBeNull();
    expect(screen.getByRole('alert').textContent).toBe(ui.tasks.timeCommentTooLong);
  });

  it('показывает инлайн-подсказку при вставке комментария сверх 500 символов и сбрасывает её после программной очистки (#1967)', () => {
    const { rerender } = render(
      <TimeEntryFields
        value={{ ...EMPTY_TIME_ENTRY, comment: 'x'.repeat(TIME_ENTRY_COMMENT_MAX) }}
        onChange={vi.fn()}
      />,
    );
    const commentInput = screen.getByLabelText(ui.tasks.timeComment);
    fireEvent.paste(commentInput, {
      clipboardData: { getData: () => 'x'.repeat(25) },
    });
    expect(screen.getByRole('status').textContent).toContain(ui.tasks.timeCommentTooLong);

    // Программный сброс черновика после сабмита формы (setDraft(EMPTY_TIME_ENTRY)):
    // подсказка «0/500 · Комментарий — не более 500 символов» не должна залипать.
    rerender(<TimeEntryFields value={EMPTY_TIME_ENTRY} onChange={vi.fn()} />);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('в layout="stacked" при ошибке часов и 500-символьном комментарии не дублирует role="alert" (#1967)', () => {
    render(
      <TimeEntryFields
        layout="stacked"
        value={{
          hours: '25',
          minutes: '0',
          comment: 'б'.repeat(TIME_ENTRY_COMMENT_MAX),
          date: '',
        }}
        onChange={vi.fn()}
        error={ui.tasks.minutesOverLimit}
      />,
    );
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('alert').textContent).toBe(ui.tasks.minutesOverLimit);
    expect(screen.getByRole('status').textContent).toContain('500/500');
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
