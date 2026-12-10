// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunningTimer, TaskDetail, TimeEntry } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

/**
 * Поповер «Учёт времени» (#1049): открытая запись таймера различает
 * «идёт» (зелёный play) и «на паузе» (жёлтая пауза). Истина — поле
 * pausedAt записи; для переходного бэкенда без поля — состояние своего
 * идущего таймера из кэша.
 */

const useTimeEntriesHook = vi.hoisted(() => vi.fn());
const runningTimerHook = vi.hoisted(() => vi.fn());

vi.mock('../api/time-api.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/time-api.js')>();
  return {
    ...actual,
    useTimeEntries: () => useTimeEntriesHook(),
    useTimeEntryHistory: () => ({ data: [], isLoading: false }),
    useAddTimeEntry: () => ({ mutate: vi.fn(), isPending: false }),
    useUpdateTimeEntry: () => ({ mutate: vi.fn(), isPending: false }),
    useDeleteTimeEntry: () => ({ mutate: vi.fn(), isPending: false }),
    useRunningTimer: () => runningTimerHook(),
  };
});

vi.mock('../../../shared/auth-store.js', () => ({
  useAuthStore: (selector: (s: { user: { id: string } }) => unknown) =>
    selector({ user: { id: 'u-me' } }),
}));

import { TaskSpentField } from './task-time.js';

const task = {
  id: 'task-1',
  number: 1,
  title: 'Задача',
  spentMinutes: 0,
  access: { canLogTime: true },
} as unknown as TaskDetail;

function entryOf(id: string, overrides: Partial<TimeEntry>): TimeEntry {
  return {
    id,
    taskId: 'task-1',
    user: { id: 'u-me', displayName: 'Я', avatarUrl: null },
    minutes: 0,
    date: '2026-11-25',
    method: 'timer',
    startedAt: '2026-11-25T08:00:00.000Z',
    endedAt: null,
    pausedAt: null,
    accumulatedSeconds: 0,
    comment: null,
    createdAt: '2026-11-25T08:00:00.000Z',
    ...overrides,
  } as TimeEntry;
}

function renderLog(entries: TimeEntry[], timer: RunningTimer | null = null) {
  useTimeEntriesHook.mockReturnValue({
    data: { pages: [{ items: entries, nextCursor: null }] },
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
  });
  runningTimerHook.mockReturnValue({ data: timer, dataUpdatedAt: Date.now() });
  render(<TaskSpentField task={task} />);
  fireEvent.click(screen.getByRole('button', { name: ui.tasks.timeTitle }));
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('TimeLog: маркер открытой записи таймера (#1049)', () => {
  it('запись с pausedAt — жёлтый маркер «На паузе»', async () => {
    renderLog([entryOf('e-1', { pausedAt: '2026-11-25T09:00:00.000Z' })]);
    const marker = await screen.findByRole('img', { name: ui.tasks.timer.paused });
    expect(marker.className).toContain('text-warning');
    expect(screen.queryByRole('img', { name: ui.tasks.timerRunning })).toBeNull();
  });

  it('запись без pausedAt — зелёный маркер «идёт»', async () => {
    renderLog([entryOf('e-1', { pausedAt: null })]);
    const marker = await screen.findByRole('img', { name: ui.tasks.timerRunning });
    expect(marker.className).toContain('text-success');
    expect(screen.queryByRole('img', { name: ui.tasks.timer.paused })).toBeNull();
  });

  it('переходный бэкенд (нет поля pausedAt у записи): пауза читается из кэша своего таймера', async () => {
    const legacy = entryOf('e-1', {});
    delete (legacy as Partial<TimeEntry>).pausedAt;
    const timer = {
      entryId: 'e-1',
      task: { id: 'task-1', number: 1, title: 'Задача' },
      startedAt: '2026-11-25T08:00:00.000Z',
      state: 'paused',
      accumulatedSeconds: 600,
      pausedAt: '2026-11-25T09:00:00.000Z',
      elapsedSeconds: 600,
    } as RunningTimer;
    renderLog([legacy], timer);
    expect(await screen.findByRole('img', { name: ui.tasks.timer.paused })).toBeTruthy();
  });

  it('закрытая запись таймера — без маркера состояния', async () => {
    renderLog([entryOf('e-1', { endedAt: '2026-11-25T10:00:00.000Z', minutes: 60 })]);
    // Закрытая запись своей авторства — кнопка удаления вместо маркера.
    expect(screen.queryByRole('img', { name: ui.tasks.timerRunning })).toBeNull();
    expect(screen.queryByRole('img', { name: ui.tasks.timer.paused })).toBeNull();
  });
});
