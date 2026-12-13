// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { slotAt } from '../../lib/meeting-calendar.js';
import { useMeetingGesture } from './use-meeting-gesture.js';

const date = '2032-03-02';
const create = vi.fn();
function Harness() {
  const gesture = useMeetingGesture(create);
  return (
    <div data-meeting-hours>
      <div data-meeting-track>
        <button
          type="button"
          onPointerDown={(e) => gesture.start(e, { mode: 'create', date, minute: 600 })}
        >
          10:00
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
