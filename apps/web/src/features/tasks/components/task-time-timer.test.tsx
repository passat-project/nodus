// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunningTimer, TaskDetail } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

/**
 * Кнопка таймера в карточке и табло useElapsed (#1049): главное действие
 * зависит от состояния — тикает здесь: «Приостановить»; на паузе здесь:
 * «Продолжить»; в покое/на чужой задаче: «Запустить». Остановка — соседний
 * сегмент с квадратом, только у активной здесь задачи.
 */

const startMutate = vi.hoisted(() => vi.fn());
const pauseMutate = vi.hoisted(() => vi.fn());
const resumeMutate = vi.hoisted(() => vi.fn());
const stopMutate = vi.hoisted(() => vi.fn());
const runningTimerHook = vi.hoisted(() => vi.fn());

vi.mock('../api/time-api.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/time-api.js')>();
  return {
    ...actual,
    useRunningTimer: () => runningTimerHook(),
    useStartTimer: () => ({ mutate: startMutate, isPending: false }),
    usePauseTimer: () => ({ mutate: pauseMutate, isPending: false }),
    useResumeTimer: () => ({ mutate: resumeMutate, isPending: false }),
    useStopTimer: () => ({ mutate: stopMutate, isPending: false }),
  };
});

import { ActionBarCompactProvider } from '../../../shared/ui/entity-card/action-bar-compact.js';
import { TaskTimerButton, useElapsed } from './task-time.js';

const TASK_ID = 'task-1';

const task = {
  id: TASK_ID,
  number: 42,
  title: 'Разводка электрики',
  spentMinutes: 90,
  access: { canLogTime: true },
} as unknown as TaskDetail;

function timerOf(state: 'running' | 'paused', taskId = TASK_ID): RunningTimer {
  return {
    entryId: 'e-1',
    task: { id: taskId, number: 42, title: 'Разводка электрики' },
    startedAt: new Date().toISOString(),
    state,
    accumulatedSeconds: 3723,
    pausedAt: state === 'paused' ? new Date().toISOString() : null,
    elapsedSeconds: 3723, // 01:02:03
  };
}

function renderButton(state: 'running' | 'paused' | 'other' | 'idle') {
  const timer =
    state === 'idle'
      ? null
      : timerOf(state === 'other' ? 'running' : state, state === 'other' ? 'task-9' : TASK_ID);
  runningTimerHook.mockReturnValue({ data: timer, dataUpdatedAt: Date.now() });
  return render(<TaskTimerButton task={task} />);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('TaskTimerButton: состояния (#1049)', () => {
  it('в покое: «Запустить» с суммой затраченного, без кнопки остановки', () => {
    renderButton('idle');
    const main = screen.getByRole('button', { name: ui.tasks.timer.start });
    // Сумма затраченного «1:30» в покое, секундное табло скрыто.
    expect(screen.getByText('1:30')).toBeTruthy();
    expect(screen.queryByRole('button', { name: ui.tasks.timer.stop })).toBeNull();

    fireEvent.click(main);
    expect(startMutate).toHaveBeenCalledTimes(1);
    expect(pauseMutate).not.toHaveBeenCalled();
  });

  it('тикает здесь: главное действие — «Приостановить» (не стоп), рядом квадрат остановки', () => {
    renderButton('running');
    const main = screen.getByRole('button', { name: ui.tasks.timer.pause });
    // Табло идущего таймера вместо суммы.
    expect(screen.getByText('01:02:03')).toBeTruthy();

    fireEvent.click(main);
    expect(pauseMutate).toHaveBeenCalledTimes(1);
    expect(stopMutate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: ui.tasks.timer.stop }));
    expect(stopMutate).toHaveBeenCalledTimes(1);
    expect(startMutate).not.toHaveBeenCalled();
  });

  it('на паузе здесь: главное действие — «Продолжить», время притушено, стоп доступен', () => {
    renderButton('paused');
    const main = screen.getByRole('button', { name: ui.tasks.timer.resume });
    const time = screen.getByText('01:02:03');
    expect(time.className).toContain('opacity-60');

    fireEvent.click(main);
    expect(resumeMutate).toHaveBeenCalledTimes(1);
    expect(pauseMutate).not.toHaveBeenCalled();

    // Остановка с паузы доступна — запись закрывается без продолжения.
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.timer.stop }));
    expect(stopMutate).toHaveBeenCalledTimes(1);
  });

  it('таймер на ДРУГОЙ задаче: здесь «Запустить» (переброс), остановки нет', () => {
    renderButton('other');
    const main = screen.getByRole('button', { name: ui.tasks.timer.start });
    expect(screen.queryByRole('button', { name: ui.tasks.timer.stop })).toBeNull();

    fireEvent.click(main);
    expect(startMutate).toHaveBeenCalledTimes(1);
  });

  it('на паузе здесь плашка жёлтая, тикающая — зелёная', () => {
    const { container: pausedView } = renderButton('paused');
    expect(pausedView.querySelector('.bg-warning-soft')).toBeTruthy();
    cleanup();

    const { container: runningView } = renderButton('running');
    expect(runningView.querySelector('.bg-success-soft')).toBeTruthy();
  });

  it('в компактном режиме — иконки с тултипом, табло скрыто (#1539)', () => {
    runningTimerHook.mockReturnValue({ data: timerOf('running'), dataUpdatedAt: Date.now() });
    render(
      <ActionBarCompactProvider compact>
        <TaskTimerButton task={task} />
      </ActionBarCompactProvider>,
    );
    const main = screen.getByRole('button', { name: ui.tasks.timer.pause });
    expect(main.getAttribute('title')).toContain('01:02:03');
    expect(screen.queryByText('01:02:03')).toBeNull();
    expect(screen.getByRole('button', { name: ui.tasks.timer.stop })).toBeTruthy();
    expect(main.className).toContain('w-9');
  });
});

describe('useElapsed (#1049): серверная база + клиентский дрейф', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('running: тикает от базы записи кэша, не от часов сервера', () => {
    const timer = timerOf('running');
    // Кэш записан 10 секунд назад с базой 3723 — на табло 3733.
    const { result } = renderHook(() => useElapsed(timer, 1_000_000 - 10_000));
    expect(result.current).toBe('01:02:13');

    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(result.current).toBe('01:02:15');
  });

  it('paused: заморожен — время клиента идёт, табло стоит', () => {
    const timer = timerOf('paused');
    const { result } = renderHook(() => useElapsed(timer, 1_000_000 - 10_000));
    expect(result.current).toBe('01:02:03');

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(result.current).toBe('01:02:03');
  });

  it('без таймера — пустая строка', () => {
    const { result } = renderHook(() => useElapsed(null, 0));
    expect(result.current).toBe('');
  });

  it('переходный бэкенд без полей паузы — фолбэк к startedAt', () => {
    const legacy = {
      entryId: 'e',
      task: { id: 't', number: 1, title: 't' },
      startedAt: new Date(1_000_000 - 90_000).toISOString(),
    } as RunningTimer;
    const { result } = renderHook(() => useElapsed(legacy, 0));
    expect(result.current).toBe('00:01:30');
  });
});
