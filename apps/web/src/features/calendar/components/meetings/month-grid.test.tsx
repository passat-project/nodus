// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ui, type MeetingSummary } from '@nodus/contracts';
import { afterEach, expect, it, vi } from 'vitest';

import {
  groupByDay,
  meetingDates,
  slotAt,
  type CalendarControls,
} from '../../lib/meeting-calendar.js';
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

const meeting: MeetingSummary = {
  ...slotAt('2032-12-10', 600, 60),
  opaqueBusy: false,
  id: '7b1f6f0e-52a4-4f0c-9d55-5c1b1a7f0a10',
  occurrenceStart: slotAt('2032-12-10', 600).startsAt,
  title: 'Планёрка отдела',
  allDay: false,
  repeating: false,
  isCompanyEvent: false,
  visibility: 'default',
  locationLabel: null,
  rsvpStatus: null,
  isOrganizer: true,
  canEdit: true,
};

function grid(items: MeetingSummary[] = []) {
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <MonthGrid
        days={groupByDay(meetingDates('month', '2032-12-01').dates, items)}
        calendar={calendar}
      />
    </QueryClientProvider>,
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

it('встреча перетаскивается на другой день: время сохраняется, перенос ждёт подтверждения', () => {
  const { cell, picked } = grid([meeting]);
  const event = screen.getAllByRole('button', { name: /Планёрка отдела/ })[0]!;
  fireEvent.pointerDown(event, pointer);
  fireEvent.pointerEnter(cell('2032-12-14'));
  expect(picked()).toBe(1);
  expect(cell('2032-12-14').querySelector('[data-month-picked]')?.textContent).toBe(meeting.title);
  expect(event.className).toContain('opacity-40');
  fireEvent.pointerUp(window, pointer);
  expect(screen.getByText(ui.calendar.meetings.dragTitle)).toBeTruthy();
  expect(create).not.toHaveBeenCalled();
});

it('возврат в исходный день и чужая встреча переноса не вызывают', () => {
  const foreign = { ...meeting, id: crypto.randomUUID(), canEdit: false, title: 'Совет' };
  const { cell } = grid([meeting, foreign]);
  fireEvent.pointerDown(screen.getAllByRole('button', { name: /Планёрка отдела/ })[0]!, pointer);
  fireEvent.pointerEnter(cell('2032-12-11'));
  fireEvent.pointerEnter(cell('2032-12-10'));
  fireEvent.pointerUp(window, pointer);
  fireEvent.pointerDown(screen.getAllByRole('button', { name: /Совет/ })[0]!, pointer);
  fireEvent.pointerEnter(cell('2032-12-12'));
  fireEvent.pointerUp(window, pointer);
  expect(screen.queryByText(ui.calendar.meetings.dragTitle)).toBeNull();
  expect(create).not.toHaveBeenCalled();
});
