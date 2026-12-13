// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { ui } from '@nodus/contracts';
import { afterEach, expect, it, vi } from 'vitest';

import { groupByDay, meetingDates, type CalendarControls } from '../../lib/meeting-calendar.js';
import { workdaysInterval } from '../../lib/meeting-layout.js';
import { MonthGrid } from './month-grid.js';

const create = vi.fn();
const calendar: CalendarControls = {
  view: 'month',
  anchor: '2032-12-01',
  today: '2032-12-01',
  colleague: null,
  selectColleague: vi.fn(),
  navigate: vi.fn(),
  shift: vi.fn(),
  create,
};
const pointer = { pointerId: 1, button: 0 };

function grid() {
  const { container } = render(
    <MonthGrid
      days={groupByDay(meetingDates('month', '2032-12-01').dates, [])}
      calendar={calendar}
    />,
  );
  const cell = (date: string) =>
    container.querySelector<HTMLElement>(`[data-month-day="${date}"]`)!;
  const button = (date: string) =>
    cell(date).querySelector<HTMLElement>('button[aria-label^="Создать встречу"]')!;
  const picked = () => container.querySelectorAll('[data-month-picked]').length;
  return { cell, button, picked };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it('протяжка через границу недели выделяет все дни подряд и открывает форму с рабочими часами', () => {
  const { cell, button, picked } = grid();
  fireEvent.pointerDown(button('2032-12-10'), pointer);
  expect(picked()).toBe(0);
  fireEvent.pointerEnter(cell('2032-12-14'));
  expect(picked()).toBe(5);
  expect(cell('2032-12-14').textContent).toContain(ui.calendar.meetings.days(5));
  fireEvent.pointerUp(window, pointer);
  expect(picked()).toBe(0);
  expect(create).toHaveBeenCalledWith('2032-12-10', workdaysInterval('2032-12-10', '2032-12-14'));
  expect(create).toHaveBeenCalledTimes(1);
});

it('протяжка назад даёт тот же период; возврат в исходный день оставляет один рабочий день', () => {
  const { cell, button } = grid();
  fireEvent.pointerDown(button('2032-12-17'), pointer);
  fireEvent.pointerEnter(cell('2032-12-15'));
  fireEvent.pointerUp(window, pointer);
  expect(create).toHaveBeenLastCalledWith(
    '2032-12-15',
    workdaysInterval('2032-12-15', '2032-12-17'),
  );
  fireEvent.pointerDown(button('2032-12-20'), pointer);
  fireEvent.pointerEnter(cell('2032-12-21'));
  fireEvent.pointerEnter(cell('2032-12-20'));
  fireEvent.pointerUp(window, pointer);
  fireEvent.click(button('2032-12-20'));
  expect(create).toHaveBeenLastCalledWith(
    '2032-12-20',
    workdaysInterval('2032-12-20', '2032-12-20'),
  );
  expect(create).toHaveBeenCalledTimes(2);
});

it('обычный клик создаёт встречу в этот день, Escape отменяет начатую протяжку', () => {
  const { cell, button, picked } = grid();
  fireEvent.pointerDown(button('2032-12-08'), pointer);
  fireEvent.pointerUp(window, pointer);
  fireEvent.click(button('2032-12-08'));
  expect(create).toHaveBeenCalledWith('2032-12-08');
  fireEvent.pointerDown(button('2032-12-08'), pointer);
  fireEvent.pointerEnter(cell('2032-12-09'));
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(picked()).toBe(0);
  fireEvent.pointerUp(window, pointer);
  expect(create).toHaveBeenCalledTimes(1);
});
