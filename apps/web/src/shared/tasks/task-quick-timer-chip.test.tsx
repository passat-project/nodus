// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Permission, ui, type RunningTimer, type TaskListItem } from '@nodus/contracts';

const apiMock = vi.hoisted(() => vi.fn());
const toastSuccess = vi.hoisted(() => vi.fn());
const toastInfo = vi.hoisted(() => vi.fn());
const toastError = vi.hoisted(() => vi.fn());

vi.mock('../api-client.js', () => ({
  api: (...args: unknown[]) => apiMock(...args),
  ApiError: class ApiError extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  },
}));

vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    info: (...args: unknown[]) => toastInfo(...args),
    error: (...args: unknown[]) => toastError(...args),
  },
}));

import { useAuthStore } from '../auth-store.js';
import { tasksKeys } from '../api/tasks-keys.js';
import { TaskQuickTimerChip, TaskSpentTimerCell } from './task-quick-timer-chip.js';
import {
  canUserLogTime,
  formatClockHm,
  formatClockHms,
  timerTodayTotalSeconds,
} from './task-timer-live.js';

function makeTask(overrides: Partial<TaskListItem> = {}): TaskListItem {
  return {
    id: 'task-1',
    number: 101,
    title: 'Проверить узлы КЖ',
    type: {
      id: 'type-1',
      name: 'Задача',
      code: 'task',
      category: 'task',
      icon: 'square-check',
      color: 'info',
    },
    stage: { id: 'st-1', name: 'В работе', systemState: 'active', order: 1, color: 'info' },
    personalStageId: null,
    priority: 'normal',
    deadline: null,
    creator: { id: 'u-creator', displayName: 'Постановщик', avatarUrl: null },
    assignee: { id: 'u-me', displayName: 'Я', avatarUrl: null },
    participants: [],
    project: null,
    parentId: null,
    nodeId: null,
    spentMinutes: 95,
    plannedMinutes: null,
    commentsCount: 0,
    checklistDone: 0,
    checklistTotal: 0,
    source: 'manual',
    customFields: {},
    updatedAt: '2026-12-28T10:00:00.000Z',
    ...overrides,
  };
}

function makeRunningTimer(overrides: Partial<RunningTimer> = {}): RunningTimer {
  return {
    entryId: 'entry-1',
    task: { id: 'task-1', number: 101, title: 'Проверить узлы КЖ' },
    startedAt: new Date().toISOString(),
    state: 'running',
    accumulatedSeconds: 0,
    pausedAt: null,
    elapsedSeconds: 3723, // 01:02:03
    todayClosedMinutes: 120,
    startedToday: true,
    ...overrides,
  };
}

function createClient(initialTimer: RunningTimer | null = null): QueryClient {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  qc.setQueryData(tasksKeys.timer(), initialTimer);
  return qc;
}

beforeEach(() => {
  useAuthStore.setState({
    user: {
      id: 'u-me',
      email: 'me@test.local',
      displayName: 'Я',
      avatarUrl: null,
      permissions: [],
    } as ReturnType<typeof useAuthStore.getState>['user'],
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('task-timer-live: чистые хелперы (#1974)', () => {
  it('форматирует ЧЧ:ММ:СС и ЧЧ:ММ', () => {
    expect(formatClockHms(0)).toBe('00:00:00');
    expect(formatClockHms(3723)).toBe('01:02:03');
    expect(formatClockHm(0)).toBe('00:00');
    expect(formatClockHm(95)).toBe('01:35');
    expect(formatClockHm(2410)).toBe('40:10');
  });

  it('timerTodayTotalSeconds учитывает startedToday', () => {
    const now = Date.now();
    const todayTimer = makeRunningTimer({
      elapsedSeconds: 300,
      todayClosedMinutes: 120,
      startedToday: true,
    });
    expect(timerTodayTotalSeconds(todayTimer, now, now)).toBe(120 * 60 + 300);

    const yesterdayTimer = makeRunningTimer({
      elapsedSeconds: 300,
      todayClosedMinutes: 120,
      startedToday: false,
    });
    expect(timerTodayTotalSeconds(yesterdayTimer, now, now)).toBe(120 * 60);
  });

  it('canUserLogTime разрешает исполнителю, соисполнителю и task.manage_any', () => {
    const task = makeTask({
      assignee: { id: 'u-ass', displayName: 'А', avatarUrl: null },
      participants: [{ id: 'u-co', displayName: 'Б', avatarUrl: null }],
    });
    expect(canUserLogTime(task, { id: 'u-ass', permissions: [] })).toBe(true);
    expect(canUserLogTime(task, { id: 'u-co', permissions: [] })).toBe(true);
    expect(canUserLogTime(task, { id: 'u-other', permissions: [] })).toBe(false);
    expect(canUserLogTime(task, { id: 'u-other', permissions: [Permission.TASK_MANAGE_ANY] })).toBe(
      true,
    );
  });
});

describe('TaskQuickTimerChip и TaskSpentTimerCell (#1974, #2028)', () => {
  it('не рендерит чип пользователю без права canLogTime', () => {
    const qc = createClient(null);
    const task = makeTask({ assignee: { id: 'u-other', displayName: 'Другой', avatarUrl: null } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <TaskQuickTimerChip task={task} variant="row" />
      </QueryClientProvider>,
    );
    expect(container.innerHTML).toBe('');
  });

  it('в покое показывает ЧЧ:ММ, по клику оптимистично стартует без TaskDetail и не всплывает к строке', async () => {
    const qc = createClient(null);
    const onRowClick = vi.fn();
    let resolveStart!: (value: RunningTimer) => void;
    apiMock.mockImplementationOnce(
      () =>
        new Promise<RunningTimer>((resolve) => {
          resolveStart = resolve;
        }),
    );
    const task = makeTask({ spentMinutes: 95 });
    render(
      <QueryClientProvider client={qc}>
        <div onClick={onRowClick}>
          <TaskQuickTimerChip task={task} variant="row" />
        </div>
      </QueryClientProvider>,
    );

    const idleBtn = screen.getByRole('button', { name: `${ui.tasks.timer.start}: 01:35` });
    expect(idleBtn.getAttribute('data-quick-timer')).toBe('idle');
    fireEvent.click(idleBtn);

    // Клик не всплыл до строки (карточка не открылась).
    expect(onRowClick).not.toHaveBeenCalled();
    // Оптимистичный старт до ответа сервера (I4): чип сразу стал активным.
    await waitFor(() => {
      expect(qc.getQueryData<RunningTimer | null>(tasksKeys.timer())?.task.id).toBe('task-1');
    });
    expect(apiMock).toHaveBeenCalledWith('/tasks/task-1/timer/start', { method: 'POST' });

    resolveStart(makeRunningTimer({ elapsedSeconds: 1 }));
  });

  it('активный тикающий чип показывает ЧЧ:ММ:СС, паузу и стоп', async () => {
    const qc = createClient(makeRunningTimer({ state: 'running', elapsedSeconds: 3723 }));
    apiMock.mockResolvedValue(makeRunningTimer({ state: 'paused', elapsedSeconds: 3723 }));
    const task = makeTask();
    render(
      <QueryClientProvider client={qc}>
        <TaskQuickTimerChip task={task} variant="card" />
      </QueryClientProvider>,
    );

    expect(screen.getByText('01:02:03')).toBeTruthy();
    const pauseBtn = screen.getByRole('button', { name: ui.tasks.timer.pause });
    const stopBtn = screen.getByRole('button', { name: ui.tasks.timer.stop });
    expect(pauseBtn).toBeTruthy();
    expect(stopBtn).toBeTruthy();

    fireEvent.click(pauseBtn);
    await waitFor(() => {
      expect(apiMock).toHaveBeenCalledWith('/tasks/timer/pause', { method: 'POST' });
    });
  });

  it('чип на паузе показывает ЧЧ:ММ (без секунд), кнопку «Продолжить» и стоп', async () => {
    const qc = createClient(makeRunningTimer({ state: 'paused', elapsedSeconds: 3723 }));
    apiMock.mockResolvedValue(makeRunningTimer({ state: 'running', elapsedSeconds: 3723 }));
    const task = makeTask();
    render(
      <QueryClientProvider client={qc}>
        <TaskQuickTimerChip task={task} variant="row" />
      </QueryClientProvider>,
    );

    expect(screen.getByText('01:02')).toBeTruthy();
    expect(screen.queryByText('01:02:03')).toBeNull();
    const resumeBtn = screen.getByRole('button', { name: ui.tasks.timer.resume });
    fireEvent.click(resumeBtn);
    await waitFor(() => {
      expect(apiMock).toHaveBeenCalledWith('/tasks/timer/resume', { method: 'POST' });
    });
  });

  it('не показывает кнопку быстрого запуска таймера для задач в статусах done и closed (#1974)', () => {
    const qc = createClient(null);
    const doneTask = makeTask({
      stage: { id: 's-done', name: 'На проверке', color: 'warning', systemState: 'done', order: 2 },
    });
    const closedTask = makeTask({
      stage: { id: 's-closed', name: 'Закрыта', color: 'success', systemState: 'closed', order: 3 },
    });
    const { rerender, container } = render(
      <QueryClientProvider client={qc}>
        <TaskQuickTimerChip task={doneTask} variant="row" />
      </QueryClientProvider>,
    );
    expect(container.querySelector('[data-quick-timer]')).toBeNull();

    rerender(
      <QueryClientProvider client={qc}>
        <TaskQuickTimerChip task={closedTask} variant="card" />
      </QueryClientProvider>,
    );
    expect(container.querySelector('[data-quick-timer]')).toBeNull();
  });

  it('гасит всплытие Enter/Space к строке таблицы, но пропускает Escape (#1974)', () => {
    const qc = createClient(null);
    const parentKeyDown = vi.fn();
    const task = makeTask();
    render(
      <QueryClientProvider client={qc}>
        <div role="row" onKeyDown={parentKeyDown}>
          <TaskQuickTimerChip task={task} variant="row" />
        </div>
      </QueryClientProvider>,
    );
    const btn = screen.getByRole('button', { name: /Запустить таймер/i });
    fireEvent.keyDown(btn, { key: 'Enter' });
    fireEvent.keyDown(btn, { key: ' ' });
    expect(parentKeyDown).not.toHaveBeenCalled();

    fireEvent.keyDown(btn, { key: 'Escape' });
    expect(parentKeyDown).toHaveBeenCalledTimes(1);
  });

  it('TaskSpentTimerCell: покой, кнопка старта по ховеру, активная капсула и статика без права (#2028)', () => {
    const task = makeTask({ spentMinutes: 125 });
    const renderCell = (timer: RunningTimer | null, item = task) =>
      render(
        <QueryClientProvider client={createClient(timer)}>
          <TaskSpentTimerCell task={item} />
        </QueryClientProvider>,
      );

    const idleView = renderCell(null);
    expect(idleView.container.querySelector('[data-spent-timer-cell]')).not.toBeNull();
    expect(idleView.container.querySelector('[data-quick-timer="idle"]')).not.toBeNull();
    idleView.unmount();

    const activeView = renderCell(makeRunningTimer({ state: 'running', elapsedSeconds: 90 }));
    expect(activeView.container.querySelector('[data-spent-timer-cell]')).toBeNull();
    expect(activeView.container.querySelector('[data-quick-timer="active"]')).not.toBeNull();
    activeView.unmount();

    const foreign = makeTask({
      spentMinutes: 60,
      assignee: { id: 'u-other', displayName: 'Другой', avatarUrl: null },
    });
    const noPermView = renderCell(null, foreign);
    expect(noPermView.container.querySelector('[data-quick-timer]')).toBeNull();
    expect(noPermView.getByText('1:00')).toBeTruthy();
  });
});
