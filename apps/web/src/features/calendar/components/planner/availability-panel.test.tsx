// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ui, type CreateMeetingBody } from '@nodus/contracts';
import { afterEach, expect, it, vi } from 'vitest';

import type { AvailabilityRow } from '../../lib/availability-rows.js';
import { slotAt } from '../../lib/meeting-calendar.js';
import { meetingDraft } from '../../lib/meeting-draft.js';
import { workdaysInterval } from '../../lib/meeting-layout.js';
import { AvailabilityPanel } from './availability-panel.js';

const t = ui.calendar.meetings;
const day = '2032-03-01';
const onPick = vi.fn();
const rows: AvailabilityRow[] = [
  {
    key: 'u1',
    name: 'Иванов Иван',
    organizer: true,
    known: true,
    busy: [slotAt(day, 780, 60)],
    away: [],
    status: t.organizer,
    approval: false,
  },
];

function panel(draft: CreateMeetingBody = meetingDraft(slotAt(day, 600, 60))) {
  const view = render(
    <AvailabilityPanel
      draft={draft}
      rows={rows}
      stale={false}
      failed={false}
      limited={false}
      retry={vi.fn()}
      onPick={onPick}
    />,
  );
  const wide = '[data-planner-track], [data-availability-row] > div';
  for (const el of view.container.querySelectorAll<HTMLElement>(wide))
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 18));
  const chip = view.container.querySelector<HTMLElement>('[data-planner-chip]')!;
  return { ...view, chip };
}
const at = (clientX: number) => ({ pointerId: 1, button: 0, clientX });

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it('чип перетаскивается по шкале: 100 пикселей из 600 — это два часа рабочего окна', () => {
  panel();
  fireEvent.pointerDown(screen.getByRole('button', { name: new RegExp(t.moveTime) }), at(150));
  fireEvent.pointerMove(window, at(190));
  expect(onPick).toHaveBeenLastCalledWith(slotAt(day, 645, 60));
  fireEvent.pointerMove(window, at(250));
  expect(onPick).toHaveBeenLastCalledWith(slotAt(day, 720, 60));
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(onPick).toHaveBeenLastCalledWith(slotAt(day, 600, 60));
  fireEvent.pointerMove(window, at(400));
  expect(onPick).toHaveBeenCalledTimes(3);
});

it('правый край растягивает встречу, клик по строке и стрелки переносят её по сетке', () => {
  const { chip, container } = panel();
  fireEvent.pointerDown(chip.querySelectorAll('span[aria-hidden]')[1]!, at(150));
  fireEvent.pointerMove(window, at(200));
  fireEvent.pointerUp(window, at(200));
  expect(onPick).toHaveBeenLastCalledWith(slotAt(day, 600, 120));
  fireEvent.click(container.querySelector('[data-availability-row] > div:nth-child(2)')!, {
    clientX: 450,
  });
  expect(onPick).toHaveBeenLastCalledWith(slotAt(day, 1020, 60));
  const button = screen.getByRole('button', { name: new RegExp(t.moveTime) });
  fireEvent.keyDown(button, { key: 'ArrowRight' });
  expect(onPick).toHaveBeenLastCalledWith(slotAt(day, 615, 60));
  fireEvent.keyDown(button, { key: 'ArrowLeft', shiftKey: true });
  expect(onPick).toHaveBeenLastCalledWith(slotAt(day, 600, 45));
});

it('пересечение с занятостью красит чип и интервал; по дням короткие встречи не показываются', () => {
  const clash = panel(meetingDraft(slotAt(day, 780, 60)));
  expect(clash.chip.className).toContain('border-danger');
  expect(clash.container.querySelector(`[title^="${t.busy}"]`)?.className).toContain('bg-danger');
  expect(screen.getByText(t.organizer)).toBeTruthy();
  cleanup();
  const trip = panel(meetingDraft(workdaysInterval(day, '2032-03-03')));
  expect(screen.getByRole('button', { name: new RegExp(t.moveTime) })).toBeTruthy();
  expect(trip.chip.className).toContain('border-primary');
  expect(trip.container.querySelector(`[title^="${t.busy}"]`)).toBeNull();
  cleanup();
  panel({ ...meetingDraft(workdaysInterval(day, '2032-03-03')), allDay: true });
  expect(screen.queryByRole('button', { name: new RegExp(t.moveTime) })).toBeNull();
});
