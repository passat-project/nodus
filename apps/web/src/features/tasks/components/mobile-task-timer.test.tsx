// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui, type TaskDetail } from '@nodus/contracts';

import { useAuthStore } from '../../../shared/auth-store.js';
import { MobileTaskTimer } from './mobile-task-timer.js';

const timeMocks = vi.hoisted(() => ({
  timer: undefined as
    | {
        task: { id: string };
        state: 'running' | 'paused';
        entryId: string;
        elapsedSeconds: number;
      }
    | undefined,
  entries: [] as Array<{
    id: string;
    minutes: number;
    date: string;
    comment: string | null;
    method: 'manual' | 'timer';
    endedAt: string | null;
    user: { id: string; displayName: string; avatarUrl: string | null };
  }>,
  hasNextPage: false,
  fetchNextPage: vi.fn(),
  start: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  stop: vi.fn(),
  add: vi.fn(),
  remove: vi.fn(),
}));

vi.mock('../api/time-api.js', () => ({
  useRunningTimer: () => ({ data: timeMocks.timer, dataUpdatedAt: Date.now() }),
  useStartTimer: () => ({ mutate: timeMocks.start, isPending: false }),
  usePauseTimer: () => ({ mutate: timeMocks.pause, isPending: false }),
  useResumeTimer: () => ({ mutate: timeMocks.resume, isPending: false }),
  useStopTimer: () => ({ mutate: timeMocks.stop, isPending: false }),
  useTimeEntries: () => ({
    data: { pages: [{ items: timeMocks.entries }] },
    hasNextPage: timeMocks.hasNextPage,
    isFetchingNextPage: false,
    fetchNextPage: timeMocks.fetchNextPage,
  }),
  useAddTimeEntry: () => ({ mutate: timeMocks.add, isPending: false }),
  useDeleteTimeEntry: () => ({ mutate: timeMocks.remove, isPending: false }),
}));

vi.mock('./task-time.js', () => ({
  useElapsed: () => '00:12:34',
}));

const taskStub = {
  id: 'task-1',
  spentMinutes: 90,
  access: { canLogTime: true },
} as unknown as TaskDetail;

describe('MobileTaskTimer', () => {
  beforeEach(() => {
    timeMocks.timer = undefined;
    timeMocks.entries = [];
    timeMocks.hasNextPage = false;
    timeMocks.fetchNextPage.mockReset();
    timeMocks.start.mockReset();
    timeMocks.pause.mockReset();
    timeMocks.resume.mockReset();
    timeMocks.stop.mockReset();
    timeMocks.add.mockReset();
    timeMocks.remove.mockReset();
    useAuthStore.setState({ user: { id: 'me-1', displayName: 'Я' } as never });
  });

  afterEach(cleanup);

  it('управляет запуском, паузой, возобновлением и остановкой таймера', () => {
    const { rerender } = render(<MobileTaskTimer task={taskStub} />);
    expect(screen.getByText(ui.tasks.timeEmpty)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: ui.tasks.timer.start }));
    expect(timeMocks.start).toHaveBeenCalledTimes(1);

    timeMocks.timer = {
      task: { id: 'task-1' },
      state: 'running',
      entryId: 'e-live',
      elapsedSeconds: 120,
    };
    rerender(<MobileTaskTimer task={taskStub} />);
    expect(screen.getByText('00:12:34')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.timer.pause }));
    expect(timeMocks.pause).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.timer.stop }));
    expect(timeMocks.stop).toHaveBeenCalledTimes(1);

    timeMocks.timer = { ...timeMocks.timer, state: 'paused' };
    rerender(<MobileTaskTimer task={taskStub} />);
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.timer.resume }));
    expect(timeMocks.resume).toHaveBeenCalledTimes(1);
  });

  it('отображает записи времени, живой бейдж, удаление своей записи, пагинацию и форму ручного ввода', () => {
    timeMocks.timer = {
      task: { id: 'task-1' },
      state: 'paused',
      entryId: 'e-live',
      elapsedSeconds: 60,
    };
    timeMocks.entries = [
      {
        id: 'e-live',
        minutes: 15,
        date: '2026-12-07',
        comment: null,
        method: 'timer',
        endedAt: null,
        user: { id: 'me-1', displayName: 'Я', avatarUrl: null },
      },
      {
        id: 'e-done',
        minutes: 45,
        date: '2026-12-06',
        comment: 'Проверка чертежей',
        method: 'manual',
        endedAt: null,
        user: { id: 'me-1', displayName: 'Я', avatarUrl: null },
      },
    ];
    timeMocks.hasNextPage = true;
    timeMocks.add.mockImplementation((_body, opts?: { onSuccess?: () => void }) => {
      opts?.onSuccess?.();
    });

    render(<MobileTaskTimer task={taskStub} />);
    expect(screen.getByText(ui.mobile.timer.pausedBadge)).toBeTruthy();
    expect(screen.getByText(/Проверка чертежей/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: ui.tasks.timeDelete }));
    expect(timeMocks.remove).toHaveBeenCalledWith('e-done');

    fireEvent.click(screen.getByRole('button', { name: ui.tasks.timeShowMore }));
    expect(timeMocks.fetchNextPage).toHaveBeenCalledTimes(1);

    // Открытие шторки ручного ввода, заполнение часов/минут и отправка.
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.timeAdd }));
    fireEvent.change(screen.getByLabelText(ui.tasks.timeHoursLabel), { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText(ui.tasks.timeMinutesLabel), { target: { value: '30' } });
    const submitBtns = screen.getAllByRole('button', { name: ui.tasks.timeAdd });
    fireEvent.click(submitBtns[submitBtns.length - 1]!);
    expect(timeMocks.add).toHaveBeenCalledWith(
      expect.objectContaining({ minutes: 90 }),
      expect.any(Object),
    );
  });
});
