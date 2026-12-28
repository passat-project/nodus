// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  Permission,
  type TaskDetail,
  type TimeEntry,
  type TimeEntryHistoryItem,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiMock = vi.fn();
const authUser = {
  id: 'u-me',
  email: 'me@example.com',
  displayName: 'Иванов Иван',
  permissions: [Permission.TASK_MANAGE_ANY],
  roles: [],
  sessionId: 's1',
};

vi.mock('../../../../shared/api-client.js', () => ({
  api: (...args: unknown[]) => apiMock(...args),
  ApiError: class extends Error {
    code = 'INTERNAL_ERROR';
  },
}));

vi.mock('../../../../shared/auth-store.js', () => ({
  useAuthStore: (sel: (s: { user: typeof authUser }) => unknown) => sel({ user: authUser }),
}));

import { TaskSpentField } from '../task-time.js';
import { TaskTimeFloatingCard } from './task-time-floating-card.js';
import { TaskTimePanelProvider } from './task-time-panel-context.js';

const task: TaskDetail = {
  id: 't-1',
  number: 418,
  title: 'Разработать модель 3D',
  description: '',
  type: {
    id: 'type-1',
    name: 'Задача',
    code: 'task.default',
    category: 'task',
    icon: 'list-checks',
  },
  stage: { id: 'st-1', name: 'В работе', color: 'blue', systemState: 'active', outcome: null },
  priority: 'normal',
  deadline: null,
  plannedMinutes: 7200,
  spentMinutes: 240,
  creator: { id: 'u-1', displayName: 'Екатерина Поломар', avatarUrl: null },
  assignee: { id: 'u-me', displayName: 'Иванов Иван', avatarUrl: null },
  coexecutors: [],
  observers: [],
  project: null,
  parent: null,
  nodeId: null,
  checklist: [],
  subtasks: [],
  relations: [],
  customFields: {},
  customFieldDefinitions: [],
  customFieldRefs: [],
  commentsCount: 0,
  conversationId: 'conv-1',
  createdAt: '2026-12-01T10:00:00Z',
  updatedAt: '2026-12-10T10:00:00Z',
  access: {
    canEdit: true,
    canDelete: true,
    canLogTime: true,
    canCheck: true,
    canManageParticipants: true,
    canChangeType: true,
    canManageRelations: true,
  },
} as unknown as TaskDetail;

const entriesFixture: TimeEntry[] = [
  {
    id: 'e-1',
    taskId: 't-1',
    user: { id: 'u-other', displayName: 'Екатерина Поломар', avatarUrl: null },
    minutes: 150,
    date: '2026-12-10',
    method: 'timer',
    startedAt: '2026-12-10T09:00:00Z',
    endedAt: '2026-12-10T11:30:00Z',
    pausedAt: null,
    accumulatedSeconds: 9000,
    comment: 'Построение 3D-модели по облаку точек на всю ширину',
    edited: true,
    createdAt: '2026-12-10T11:30:00Z',
  },
];

const historyFixture: TimeEntryHistoryItem[] = [
  {
    id: 'h-1',
    entryId: 'e-1',
    kind: 'updated',
    actor: { id: 'u-me', displayName: 'Иванов Иван', avatarUrl: null },
    entryAuthor: { id: 'u-other', displayName: 'Екатерина Поломар', avatarUrl: null },
    minutes: null,
    date: null,
    method: null,
    comment: null,
    changes: { minutes: { from: 180, to: 150 } },
    createdAt: '2026-12-10T12:00:00Z',
  },
];

function renderHost() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TaskTimePanelProvider>
        <TaskSpentField task={task} />
        <TaskTimeFloatingCard task={task} />
      </TaskTimePanelProvider>
    </QueryClientProvider>,
  );
}

describe('TaskTimeFloatingCard: парящая карточка, редактирование и история (#1374)', () => {
  beforeEach(() => {
    apiMock.mockReset();
    apiMock.mockImplementation((url: string, opts?: { method?: string; body?: unknown }) => {
      if (url === '/tasks/timer') return Promise.resolve(null);
      if (url.startsWith('/tasks/t-1/time-entries/history')) return Promise.resolve(historyFixture);
      if (url.startsWith('/tasks/t-1/time-entries') && (!opts?.method || opts.method === 'GET')) {
        return Promise.resolve({ items: entriesFixture, nextCursor: null });
      }
      if (url === '/tasks/t-1/time-entries' && opts?.method === 'POST') {
        return Promise.resolve({ ...entriesFixture[0], id: 'e-new' });
      }
      if (url === '/tasks/time-entries/e-1' && opts?.method === 'PATCH') {
        return Promise.resolve({ ...entriesFixture[0], minutes: 120, edited: true });
      }
      return Promise.resolve(undefined);
    });
  });

  afterEach(cleanup);

  it('открывается кликом по «Затрачено времени» (маска Ч ч ММ м), показывает столбцы Дата → Время → Сотрудник и комментарий', async () => {
    renderHost();
    expect(screen.queryByTestId('time-floating-card')).toBeNull();
    expect(screen.getByLabelText(ui.tasks.timeTitle).textContent).toBe('4 ч 00 м');

    fireEvent.click(screen.getByLabelText(ui.tasks.timeTitle));
    expect(screen.getByTestId('time-floating-card')).toBeTruthy();

    expect(await screen.findByText('2 ч 30 м')).toBeTruthy();
    expect(screen.getAllByText('10.12.2026').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Екатерина Поломар')).toBeTruthy();
    expect(screen.getByText('Построение 3D-модели по облаку точек на всю ширину')).toBeTruthy();
  });

  it('по клику на «изм.» открывает вкладку «История изменений» с фильтром по записи и позволяет перейти ко всей истории', async () => {
    renderHost();
    fireEvent.click(screen.getByLabelText(ui.tasks.timeTitle));

    const badge = await screen.findByText(ui.tasks.timeEditedBadge);
    fireEvent.click(badge);
    expect(await screen.findByText(/3 ч → 2 ч 30 м/)).toBeTruthy();
    expect(screen.getByText(ui.tasks.timeHistoryFooterHint)).toBeTruthy();
    expect(apiMock).toHaveBeenCalledWith('/tasks/t-1/time-entries/history?entryId=e-1');

    // Кнопка «Вся история» снимает фильтр по одной записи.
    fireEvent.click(screen.getByText(ui.tasks.timeHistoryAll));
    await waitFor(() => expect(apiMock).toHaveBeenCalledWith('/tasks/t-1/time-entries/history'));

    // Esc на экране «История» возвращает к записям, второй Esc закрывает карточку.
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByText(ui.tasks.timeColumnDate)).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('time-floating-card')).toBeNull();
  });

  it('добавляет новую запись через поля Часы/Минуты и редактирует существующую запись', async () => {
    renderHost();
    fireEvent.click(screen.getByLabelText(ui.tasks.timeTitle));
    await screen.findByText('2 ч 30 м');

    fireEvent.change(screen.getByLabelText(ui.tasks.timeHoursLabel), { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText(ui.tasks.timeMinutesLabel), { target: { value: '15' } });
    fireEvent.click(screen.getByText(ui.tasks.timeAdd));

    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith(
        '/tasks/t-1/time-entries',
        expect.objectContaining({
          method: 'POST',
          body: expect.objectContaining({ minutes: 75 }),
        }),
      ),
    );

    // Админ (task.manage_any) может редактировать чужую запись.
    fireEvent.click(screen.getByLabelText(ui.tasks.timeEdit));
    const hoursInputs = screen.getAllByLabelText(ui.tasks.timeHoursLabel);
    const editHours = hoursInputs[hoursInputs.length - 1]!;
    const minutesInputs = screen.getAllByLabelText(ui.tasks.timeMinutesLabel);
    const editMinutes = minutesInputs[minutesInputs.length - 1]!;
    fireEvent.change(editHours, { target: { value: '2' } });
    fireEvent.change(editMinutes, { target: { value: '0' } });
    fireEvent.click(screen.getByText(ui.common.save));

    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith(
        '/tasks/time-entries/e-1',
        expect.objectContaining({
          method: 'PATCH',
          body: expect.objectContaining({ minutes: 120 }),
        }),
      ),
    );
  });

  it('в мобильном внешнем режиме (onOpenOverride) кнопка «Затрачено» не ставит aria-expanded и переводит в колбэк (#1967)', () => {
    const onOpenTime = vi.fn();
    render(
      <TaskTimePanelProvider onOpenOverride={onOpenTime}>
        <TaskSpentField task={task} />
      </TaskTimePanelProvider>,
    );
    const button = screen.getByRole('button', { name: ui.tasks.timeTitle });
    expect(button.getAttribute('aria-expanded')).toBeNull();
    fireEvent.click(button);
    expect(onOpenTime).toHaveBeenCalledTimes(1);
  });
});
