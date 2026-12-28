// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunningTimer } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

/**
 * Чип таймера в топбаре (#1049): плашка НЕ пропадает на паузе — у неё два
 * видимых состояния (тикает — зелёная, пауза — жёлтая с замороженным
 * временем) и невидимое — только когда таймера нет вовсе.
 */

const pauseMutate = vi.hoisted(() => vi.fn());
const resumeMutate = vi.hoisted(() => vi.fn());
const stopMutate = vi.hoisted(() => vi.fn());
const openCard = vi.hoisted(() => vi.fn());
const runningTimerHook = vi.hoisted(() => vi.fn());

vi.mock('../api/time-api.js', async (importOriginal) => {
  // Частичная подмена: хуки данных — заглушки, а чистый расчёт табло
  // timerElapsedSeconds (его дёргает useElapsed из task-time.js) — реальный.
  const actual = await importOriginal<typeof import('../api/time-api.js')>();
  return {
    ...actual,
    useRunningTimer: () => runningTimerHook(),
    usePauseTimer: () => ({ mutate: pauseMutate, isPending: false }),
    useResumeTimer: () => ({ mutate: resumeMutate, isPending: false }),
    useStopTimer: () => ({ mutate: stopMutate, isPending: false }),
  };
});

vi.mock('../../../app/shell/use-card-stack.js', () => ({
  useOpenCard: () => openCard,
}));

import { RunningTimerChip } from './running-timer-chip.js';

function timerOf(state: 'running' | 'paused'): RunningTimer {
  return {
    entryId: 'e-1',
    task: { id: 'task-1', number: 42, title: 'Разводка электрики' },
    startedAt: new Date().toISOString(),
    state,
    accumulatedSeconds: 3723,
    pausedAt: state === 'paused' ? new Date().toISOString() : null,
    elapsedSeconds: 3723, // 01:02:03
  } as RunningTimer;
}

function renderChip(state: 'running' | 'paused' | null) {
  runningTimerHook.mockReturnValue({
    data: state === null ? null : timerOf(state),
    dataUpdatedAt: Date.now(),
  });
  return render(<RunningTimerChip />);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('RunningTimerChip: состояния (#1049)', () => {
  it('без таймера — пусто', () => {
    const { container } = renderChip(null);
    expect(container.innerHTML).toBe('');
  });

  it('тикает: зелёная плашка, № и время, кнопки «Приостановить» и «Остановить»', () => {
    renderChip('running');
    const chip = screen.getByText('№42').closest('[data-timer-state]');
    expect(chip?.getAttribute('data-timer-state')).toBe('running');
    expect(chip?.className).toContain('bg-success-soft');
    // Табло — по серверной базе elapsedSeconds (01:02:03), без пересчёта часов.
    expect(screen.getByText('01:02:03')).toBeTruthy();
    expect(screen.getByRole('button', { name: ui.tasks.timer.pause })).toBeTruthy();
    expect(screen.getByRole('button', { name: ui.tasks.timer.stop })).toBeTruthy();
    // Кнопки «Продолжить» у тикающего таймера нет.
    expect(screen.queryByRole('button', { name: ui.tasks.timer.resume })).toBeNull();
  });

  it('на паузе: плашка НЕ пропадает — жёлтая, время притушено, «Продолжить» + «Остановить»', () => {
    renderChip('paused');
    const chip = screen.getByText('№42').closest('[data-timer-state]');
    expect(chip?.getAttribute('data-timer-state')).toBe('paused');
    expect(chip?.className).toContain('bg-warning-soft');
    // Время заморожено на серверной базе и визуально приглушено.
    const time = screen.getByText('01:02:03');
    expect(time.className).toContain('opacity-60');
    expect(screen.getByRole('button', { name: ui.tasks.timer.resume })).toBeTruthy();
    expect(screen.getByRole('button', { name: ui.tasks.timer.stop })).toBeTruthy();
    expect(screen.queryByRole('button', { name: ui.tasks.timer.pause })).toBeNull();
  });

  it('клик по номеру/времени открывает карточку задачи', () => {
    renderChip('running');
    fireEvent.click(screen.getByText('№42'));
    expect(openCard).toHaveBeenCalledWith({ kind: 'task', id: 'task-1' });
  });

  it('тикает: «Приостановить» зовёт pause, «Остановить» — stop', () => {
    renderChip('running');
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.timer.pause }));
    expect(pauseMutate).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.timer.stop }));
    expect(stopMutate).toHaveBeenCalledTimes(1);
    expect(resumeMutate).not.toHaveBeenCalled();
  });

  it('на паузе: «Продолжить» зовёт resume, «Остановить» — stop', () => {
    renderChip('paused');
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.timer.resume }));
    expect(resumeMutate).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.timer.stop }));
    expect(stopMutate).toHaveBeenCalledTimes(1);
    expect(pauseMutate).not.toHaveBeenCalled();
  });

  it('показывает сводку «Сегодня Ч:ММ» с учётом закрытых записей дня и активного таймера (#1974)', () => {
    runningTimerHook.mockReturnValue({
      data: {
        ...timerOf('running'),
        todayClosedMinutes: 180, // 3:00 закрытых + 1:02 активного = 4:02
        startedToday: true,
      },
      dataUpdatedAt: Date.now(),
    });
    render(<RunningTimerChip />);
    const todayEl = screen.getByText('4:02').closest('[data-timer-today]');
    expect(todayEl).toBeTruthy();
  });

  it('если таймер запущен вчера (startedToday: false), в «Сегодня» не добавляет его минуты (#1974)', () => {
    runningTimerHook.mockReturnValue({
      data: {
        ...timerOf('paused'),
        todayClosedMinutes: 90,
        startedToday: false,
      },
      dataUpdatedAt: Date.now(),
    });
    render(<RunningTimerChip />);
    expect(screen.getByText('1:30')).toBeTruthy();
  });
});
