// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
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
import { useDayMove } from './use-day-move.js';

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

const trip: MeetingSummary = {
  ...meeting,
  ...workdaysInterval('2032-12-10', '2032-12-14'),
  id: crypto.randomUUID(),
  title: 'Выезд на объект',
};
const start = (item: MeetingSummary, date: string, span = 1, event?: object) =>
  ({ active: { data: { current: { item, date, span } } }, activatorEvent: event }) as never;

it('встреча на несколько дней — одна полоса на неделю: пять дней дают две полосы, а не пять чипов', () => {
  const { cell } = grid([trip, meeting]);
  const bars = screen.getAllByRole('button', { name: /Выезд на объект/ });
  expect(bars.map((bar) => bar.parentElement!.dataset.laneSpan)).toEqual(['3', '2']);
  expect(bars[0]!.getAttribute('aria-label')).toBe(
    '10.12.2032 09:00 – 14.12.2032 18:00 · Выезд на объект',
  );
  // Полоса стоит выше встречи того же дня; на второй неделе время начала не повторяется.
  expect(bars[0]!.parentElement!.dataset.laneEntry).toBe('0');
  expect(
    screen.getByRole('button', { name: /Планёрка отдела/ }).parentElement!.dataset.laneEntry,
  ).toBe('1');
  expect(bars[0]!.textContent).toContain('09:00');
  expect(bars[1]!.textContent).toBe('Выезд на объект');
  // Чипы лежат поверх ячеек, поэтому протяжка по дням идёт сквозь них.
  fireEvent.pointerDown(
    cell('2032-12-08').querySelector('button[aria-label^="Создать встречу"]')!,
    pointer,
  );
  expect(bars[0]!.parentElement!.className).toContain('pointer-events-none');
  fireEvent.pointerUp(window, pointer);
  expect(bars[0]!.parentElement!.className).not.toContain('pointer-events-none');
});

it('записи сверх видимых дорожек уходят в «Ещё N» со списком всего дня', () => {
  const t = ui.calendar.meetings;
  const user = { id: crypto.randomUUID(), displayName: 'Анна Воронина', avatarUrl: null };
  const busy = [540, 600, 660, 720].map((minute, i) => ({
    ...meeting,
    ...slotAt('2032-12-15', minute, 30),
    id: crypto.randomUUID(),
    title: `Встреча ${i}`,
  }));
  const deadline = {
    id: 't',
    number: 41,
    title: 'Смета',
    deadline: slotAt('2032-12-15', 720).startsAt,
  };
  render(
    <MonthGrid
      days={groupByDay(dates, busy, [deadline], [{ date: '2032-12-15', user }])}
      calendar={calendar}
    />,
  );
  // Три дорожки: день рождения, срок задачи и первая встреча; остальные три — в «Ещё 3».
  expect(screen.getByRole('button', { name: t.birthday(user.displayName) })).toBeTruthy();
  expect(screen.getByRole('button', { name: /Задача №41/ }).textContent).toBe('№41');
  expect(screen.getAllByRole('button', { name: /Встреча \d/ })).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: t.more(3) }));
  expect(screen.getAllByRole('button', { name: /Встреча \d/ })).toHaveLength(5);
  expect(screen.getByText('Задача №41 · Смета')).toBeTruthy();
});

it('перенос: встреча едет целиком на день под курсором, бросок ждёт подтверждения', () => {
  const { result } = renderHook(() => useDayMove());
  act(() => result.current.dnd.onDragStart(start(meeting, '2032-12-10')));
  expect(result.current.dragged).toBe(meeting);
  expect(result.current.lanes).toEqual({ moving: meeting, incoming: null });
  act(() => result.current.dnd.onDragOver({ over: { id: '2032-12-14' } } as never));
  expect(result.current.lanes?.incoming).toMatchObject(slotAt('2032-12-14', 600, 60));
  act(() => result.current.dnd.onDragEnd({ over: { id: '2032-12-14' } } as never));
  expect(result.current.dragged).toBeNull();
  expect(result.current.change).toEqual({ item: meeting, interval: slotAt('2032-12-14', 600, 60) });
  expect(result.current.lanes?.incoming).toBeTruthy();
  act(() => result.current.clear());
  expect(result.current).toMatchObject({ lanes: null, change: null });
});

it('полосу на несколько дней можно взять за любой день: сдвиг считается от него', () => {
  const { result } = renderHook(() => useDayMove());
  const chip = { getBoundingClientRect: () => ({ left: 100, width: 300 }) };
  // Полоса недели занимает пятницу — воскресенье; взяли за субботу, бросили на среду.
  const press = { clientX: 250, target: { closest: () => chip } };
  act(() => result.current.dnd.onDragStart(start(trip, '2032-12-10', 3, press)));
  act(() => result.current.dnd.onDragOver({ over: { id: '2032-12-08' } } as never));
  act(() => result.current.dnd.onDragEnd({ over: { id: '2032-12-08' } } as never));
  expect(result.current.change?.interval).toEqual(workdaysInterval('2032-12-07', '2032-12-11'));
});

it('бросок в исходный день, за пределы сетки и отмена переноса ничего не меняют', () => {
  const { result } = renderHook(() => useDayMove());
  act(() => result.current.dnd.onDragStart(start(meeting, '2032-12-10')));
  act(() => result.current.dnd.onDragOver({ over: { id: '2032-12-14' } } as never));
  act(() => result.current.dnd.onDragOver({ over: null } as never));
  expect(result.current.lanes?.incoming).toBeNull();
  act(() => result.current.dnd.onDragEnd({ over: null } as never));
  expect(result.current).toMatchObject({ moving: null, change: null });
  act(() => result.current.dnd.onDragStart(start(meeting, '2032-12-10')));
  act(() => result.current.dnd.onDragOver({ over: { id: '2032-12-20' } } as never));
  act(() => result.current.dnd.onDragCancel());
  expect(result.current).toMatchObject({ moving: null, change: null, lanes: null });
});
