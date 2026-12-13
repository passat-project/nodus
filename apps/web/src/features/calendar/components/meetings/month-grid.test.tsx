// @vitest-environment jsdom
import { DndContext } from '@dnd-kit/core';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { ui, type MeetingSummary } from '@nodus/contracts';
import { afterEach, expect, it, vi } from 'vitest';

import {
  groupByDay,
  meetingDates,
  slotAt,
  type CalendarControls,
} from '../../lib/meeting-calendar.js';
import { moveInDays, workdaysInterval } from '../../lib/meeting-layout.js';
import { DayAgenda } from './day-agenda.js';
import { MonthGrid } from './month-grid.js';
import { useMonthMove } from './use-month-move.js';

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
const dates = meetingDates('month', '2032-12-01').dates;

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
  const { container } = render(<MonthGrid days={groupByDay(dates, items)} calendar={calendar} />);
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

const at = (minute: number, title: string): MeetingSummary => ({
  ...meeting,
  ...slotAt('2032-12-14', minute, 30),
  id: crypto.randomUUID(),
  title,
});
const titles = (day: { events: { opaqueBusy: boolean; title?: string }[] }) =>
  day.events.map((event) => event.title);

it('перенос: встреча встаёт в очередь нового дня по времени, след остаётся, бросок ждёт подтверждения', () => {
  const days = groupByDay(dates, [meeting, at(540, 'Утро'), at(900, 'Вечер')]);
  const { result } = renderHook(() => useMonthMove(days));
  const start = { active: { data: { current: { item: meeting, date: '2032-12-10' } } } };
  act(() => result.current.dnd.onDragStart(start as never));
  expect(result.current.dragged).toBe(meeting);
  expect(result.current.days).toBe(days);
  act(() => result.current.dnd.onDragOver({ over: { id: '2032-12-14' } } as never));
  const target = result.current.days.find((day) => day.date === '2032-12-14')!;
  expect(titles(target)).toEqual(['Утро', meeting.title, 'Вечер']);
  expect(target.incoming).toMatchObject(slotAt('2032-12-14', 600, 60));
  expect(titles(result.current.days.find((day) => day.date === '2032-12-10')!)).toEqual([
    meeting.title,
  ]);
  act(() => result.current.dnd.onDragEnd());
  expect(result.current.dragged).toBeNull();
  expect(result.current.change).toEqual({ item: meeting, interval: slotAt('2032-12-14', 600, 60) });
  expect(result.current.days.find((day) => day.date === '2032-12-14')!.incoming).toBeTruthy();
  act(() => result.current.clear());
  expect(result.current.days).toBe(days);
  expect(result.current.change).toBeNull();
});

it('бросок в исходный день и отмена переноса ничего не меняют', () => {
  const days = groupByDay(dates, [meeting]);
  const { result } = renderHook(() => useMonthMove(days));
  const start = { active: { data: { current: { item: meeting, date: '2032-12-10' } } } };
  act(() => result.current.dnd.onDragStart(start as never));
  act(() => result.current.dnd.onDragOver({ over: null } as never));
  act(() => result.current.dnd.onDragEnd());
  expect(result.current).toMatchObject({ moving: null, change: null });
  act(() => result.current.dnd.onDragStart(start as never));
  act(() => result.current.dnd.onDragOver({ over: { id: '2032-12-20' } } as never));
  act(() => result.current.dnd.onDragCancel());
  expect(result.current).toMatchObject({ moving: null, change: null, days });
});

it('место переносимой встречи видно среди скрытых: показаны оно и соседи по времени', () => {
  const others = [540, 600, 660, 720, 780].map((minute, i) => at(minute, `Встреча ${i}`));
  const late = { ...meeting, ...slotAt('2032-12-10', 690, 30) };
  const day = moveInDays(groupByDay(dates, [late, ...others]), late, 4).find(
    (entry) => entry.date === '2032-12-14',
  )!;
  render(
    <DndContext>
      <DayAgenda day={day} month drag moving={late} />
    </DndContext>,
  );
  const chips = screen.getAllByRole('button', { name: /Встреча|Планёрка/ });
  expect(chips.map((chip) => chip.getAttribute('aria-label'))).toEqual([
    '11:00–11:30 · Встреча 2',
    '11:30–12:00 · Планёрка отдела',
    '12:00–12:30 · Встреча 3',
  ]);
  expect(chips[1]!.className).toContain('border-dashed');
  expect(screen.getByText(ui.calendar.meetings.more(3))).toBeTruthy();
});
