// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { slotAt } from '../../lib/meeting-calendar.js';
import { useMeetingGesture } from './use-meeting-gesture.js';

const date = '2032-03-02';
const create = vi.fn();
const sampleMeeting = {
  opaqueBusy: false as const,
  id: '00000000-0000-4000-8000-000000000001',
  occurrenceStart: slotAt(date, 600, 60).startsAt,
  ...slotAt(date, 600, 60),
  title: 'Планёрка',
  allDay: false,
  repeating: false,
  isCompanyEvent: false,
  visibility: 'default' as const,
  locationLabel: null,
  rsvpStatus: 'accepted' as const,
  isOrganizer: true,
  canEdit: true,
};

function Harness() {
  const gesture = useMeetingGesture(create);
  return (
    <div data-meeting-hours>
      <div data-meeting-track data-day-index="0" data-day-count="1">
        <button
          type="button"
          onPointerDown={(e) => gesture.start(e, { mode: 'create', date, minute: 600 })}
        >
          10:00
        </button>
        <button
          type="button"
          onPointerDown={(e) => gesture.start(e, { mode: 'resize', period: sampleMeeting })}
        >
          resize
        </button>
        <button
          type="button"
          onPointerDown={(e) => gesture.start(e, { mode: 'move', period: sampleMeeting })}
        >
          move
        </button>
        <output>{JSON.stringify(gesture.preview)}</output>
      </div>
    </div>
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it.each([601, 614, 629])(
  'при захвате на минуте %i переключает рамку на границе ячеек и передаёт именно её в форму',
  (y) => {
    const { container } = render(<Harness />);
    const track = container.querySelector<HTMLElement>('[data-meeting-track]')!;
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 180, 1440));
    const point = (clientY: number) => ({ pointerId: 1, button: 0, clientX: 30, clientY });
    fireEvent.pointerDown(screen.getByText('10:00'), point(y));
    fireEvent.pointerMove(window, point(630));
    expect(screen.getByRole('status').textContent).toBe(JSON.stringify(slotAt(date, 600, 60)));
    fireEvent.pointerMove(window, point(599));
    expect(screen.getByRole('status').textContent).toBe(JSON.stringify(slotAt(date, 570, 60)));
    fireEvent.pointerUp(window, point(599));
    expect(create).toHaveBeenCalledWith(date, slotAt(date, 570, 60));
    expect(create).toHaveBeenCalledTimes(1);
  },
);

it('растяжение (resize) не меняет день при уходе курсора в сторону, а перенос держится в видимых колонках', () => {
  const { container } = render(<Harness />);
  const track = container.querySelector<HTMLElement>('[data-meeting-track]')!;
  vi.spyOn(track, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 0, 180, 1440));
  fireEvent.pointerDown(screen.getByText('resize'), {
    pointerId: 1,
    button: 0,
    clientX: 150,
    clientY: 660,
  });
  fireEvent.pointerMove(window, { pointerId: 1, button: 0, clientX: 50, clientY: 720 });
  expect(screen.getByRole('status').textContent).toBe(JSON.stringify(slotAt(date, 600, 120)));
  fireEvent.pointerUp(window, { pointerId: 1, button: 0, clientX: 50, clientY: 720 });
});
