// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, ui } from '@nodus/contracts';

const { apiMock, toastSuccess, toastInfo, toastError, openCardMock, windowMock } = vi.hoisted(
  () => ({
    apiMock: vi.fn(),
    toastSuccess: vi.fn(),
    toastInfo: vi.fn(),
    toastError: vi.fn(),
    openCardMock: vi.fn(),
    windowMock: vi.fn(),
  }),
);

vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    info: (...args: unknown[]) => toastInfo(...args),
    error: (...args: unknown[]) => toastError(...args),
  },
}));

vi.mock('../../../app/shell/use-card-stack.js', () => ({
  useOpenCard: () => openCardMock,
}));

vi.mock('../../../shared/api-client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../shared/api-client.js')>();
  return {
    ...actual,
    api: (...args: unknown[]) => apiMock(...args),
  };
});

vi.mock('./timer-start-transition-modals.js', () => ({
  TimerStartTransitionModals: (props: Record<string, unknown>) => {
    windowMock(props);
    return props.windowState ? <div data-testid="timer-transition-window" /> : null;
  },
}));

import { dispatchSmartTimerStart } from '../../../shared/tasks/timer-start-bridge.js';
import { TimerStartTransitionHost } from './timer-start-transition-host.js';

function renderHost() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <TimerStartTransitionHost />
    </QueryClientProvider>,
  );
  return { client, ...view };
}

/** Фикстура ответа `GET /tasks/:id` для задачи в ожидании. */
function makeBacklogDetail(id: string, number: number, title: string, canEdit = true) {
  return {
    id,
    number,
    title,
    parentId: null,
    stage: { id: 's-backlog', name: 'Ожидание', color: 'neutral', systemState: 'backlog' },
    access: { canEdit, canLogTime: true, canCheck: canEdit },
    press: null,
  };
}

/** Фикстура перехода из ожидания в `active`. */
function makeWorkTransition(id: string, form: Record<string, unknown> | null = null) {
  return {
    id,
    name: 'Взять в работу',
    fromStageId: 's-backlog',
    toStageId: 's-active',
    toStageState: 'active',
    display: 'primary',
    intent: 'action',
    blockedBy: [],
    canOverride: false,
    form,
  };
}

/** Фикстура запущенного таймера `POST /tasks/:id/timer/start`. */
function makeRunningTimer(entryId: string, id: string, number: number, title: string) {
  return {
    entryId,
    task: { id, number, title },
    startedAt: '2026-12-28T10:00:00Z',
    state: 'running',
    accumulatedSeconds: 0,
    pausedAt: null,
    elapsedSeconds: 0,
  };
}

afterEach(() => {
  cleanup();
  apiMock.mockReset();
  toastSuccess.mockReset();
  toastInfo.mockReset();
  toastError.mockReset();
  openCardMock.mockReset();
  windowMock.mockReset();
});

describe('TimerStartTransitionHost (#1974)', () => {
  it('для задачи уже в active сразу вызывает POST /timer/start без загрузки переходов', async () => {
    apiMock.mockResolvedValueOnce(makeRunningTimer('e1', 't1', 1, 'Работа'));
    renderHost();

    expect(
      dispatchSmartTimerStart({ id: 't1', number: 1, title: 'Работа', stageSystemState: 'active' }),
    ).toBe(true);

    await waitFor(() => {
      expect(apiMock).toHaveBeenCalledTimes(1);
      expect(apiMock).toHaveBeenCalledWith('/tasks/t1/timer/start', { method: 'POST' });
    });
  });

  it('для задачи в done/closed показывает подсказку и не шлёт сетевых запросов', async () => {
    renderHost();

    dispatchSmartTimerStart({ id: 't2', number: 2, title: 'Закрыта', stageSystemState: 'closed' });
    await waitFor(() => {
      expect(toastInfo).toHaveBeenCalledWith(ui.tasks.timer.onlyInWorkHint);
    });
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('для задачи в backlog со свободным переходом в active переводит задачу и стартует таймер', async () => {
    apiMock
      .mockResolvedValueOnce(makeBacklogDetail('t3', 3, 'Из ожидания'))
      .mockResolvedValueOnce([makeWorkTransition('tr-work')])
      .mockResolvedValueOnce({
        task: {
          id: 't3',
          parentId: null,
          stage: {
            id: 's-active',
            name: 'В работе',
            color: 'info',
            systemState: 'active',
            order: 1,
          },
        },
        transitions: [],
      })
      .mockResolvedValueOnce(makeRunningTimer('e3', 't3', 3, 'Из ожидания'));

    renderHost();
    dispatchSmartTimerStart({
      id: 't3',
      number: 3,
      title: 'Из ожидания',
      stageSystemState: 'backlog',
    });

    await waitFor(() => {
      expect(apiMock).toHaveBeenCalledWith('/tasks/t3/transitions/tr-work', {
        method: 'POST',
        body: {},
      });
      expect(apiMock).toHaveBeenCalledWith('/tasks/t3/timer/start', { method: 'POST' });
      expect(toastSuccess).toHaveBeenCalledWith(ui.tasks.timer.takeToWorkAndStart);
    });
  });

  it('открывает окно перехода, если переход в active требует заполнения формы', async () => {
    apiMock
      .mockResolvedValueOnce(makeBacklogDetail('t4', 4, 'С формой'))
      .mockResolvedValueOnce([makeWorkTransition('tr-work-form', { enabled: true, fields: [] })]);

    const { findByTestId } = renderHost();
    dispatchSmartTimerStart({
      id: 't4',
      number: 4,
      title: 'С формой',
      stageSystemState: 'backlog',
    });

    expect(await findByTestId('timer-transition-window')).toBeTruthy();
    expect(apiMock).not.toHaveBeenCalledWith('/tasks/t4/timer/start', expect.anything());
  });

  it('без доступного перехода пробует прямой старт и мягко поясняет при 409 TASK_TIMER_STAGE_NOT_ACTIVE', async () => {
    const { ApiError } = await import('../../../shared/api-client.js');
    apiMock
      .mockResolvedValueOnce(makeBacklogDetail('t5', 5, 'Без перехода', false))
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(
        new ApiError(ErrorCode.TASK_TIMER_STAGE_NOT_ACTIVE, 'not active', 409),
      );

    renderHost();
    dispatchSmartTimerStart({
      id: 't5',
      number: 5,
      title: 'Без перехода',
      stageSystemState: 'backlog',
    });

    await waitFor(() => {
      expect(toastInfo).toHaveBeenCalledWith(ui.tasks.timer.startNeedsWork);
    });
  });

  it('отменяет устаревший асинхронный старт задачи A при быстром переключении на задачу B (#1974)', async () => {
    let resolveDetailA!: (value: unknown) => void;
    const detailAPromise = new Promise((resolve) => {
      resolveDetailA = resolve;
    });
    apiMock.mockImplementation((url: string) => {
      if (url === '/tasks/tA') return detailAPromise;
      if (url === '/tasks/tB/timer/start') {
        return Promise.resolve(makeRunningTimer('eB', 'tB', 20, 'Задача B'));
      }
      return Promise.resolve([]);
    });

    renderHost();
    dispatchSmartTimerStart({
      id: 'tA',
      number: 10,
      title: 'Задача A',
      stageSystemState: 'backlog',
    });
    dispatchSmartTimerStart({
      id: 'tB',
      number: 20,
      title: 'Задача B',
      stageSystemState: 'active',
    });

    await waitFor(() => {
      expect(apiMock).toHaveBeenCalledWith('/tasks/tB/timer/start', { method: 'POST' });
    });

    resolveDetailA(makeBacklogDetail('tA', 10, 'Задача A'));
    await new Promise((r) => setTimeout(r, 20));
    expect(apiMock).not.toHaveBeenCalledWith('/tasks/tA/transitions');
    expect(apiMock).not.toHaveBeenCalledWith('/tasks/tA/timer/start', expect.anything());
  });

  it('показывает toast.error при непредвиденной ошибке 500 в окне перехода (не глотает молча, #1974)', async () => {
    const { ApiError } = await import('../../../shared/api-client.js');
    apiMock
      .mockResolvedValueOnce(makeBacklogDetail('t6', 6, 'С ошибкой 500'))
      .mockResolvedValueOnce([makeWorkTransition('tr-500', { enabled: true, fields: [] })])
      .mockRejectedValueOnce(new ApiError('INTERNAL_ERROR', 'Boom', 500));

    const { findByTestId } = renderHost();
    dispatchSmartTimerStart({
      id: 't6',
      number: 6,
      title: 'С ошибкой 500',
      stageSystemState: 'backlog',
    });
    await findByTestId('timer-transition-window');

    const lastProps = windowMock.mock.calls.at(-1)?.[0] as {
      onSubmitWindow: (body: Record<string, unknown>) => void;
    };
    lastProps.onSubmitWindow({});

    await waitFor(() => {
      expect(toastError).toHaveBeenCalled();
    });
  });
});
