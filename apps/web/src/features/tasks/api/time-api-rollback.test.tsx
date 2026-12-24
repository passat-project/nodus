// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import type { ReactNode } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { RunningTimer, TaskDetail } from '@nodus/contracts';

import { tasksKeys } from '../../../shared/api/tasks-keys.js';
import {
  timerElapsedSeconds,
  usePauseTimer,
  useResumeTimer,
  useStartTimer,
  useStopTimer,
} from './time-api.js';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

/**
 * Откат мутаций таймера с сохранением `dataUpdatedAt` и сериализация параллельных
 * кликов через общий `scope: { id: 'tasks-timer' }`.
 */

const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.clearAllMocks();
});
afterAll(() => server.close());

const TASK_A = 'task-a';
const TASK_B = 'task-b';

function makeTimer(
  state: 'running' | 'paused',
  overrides: Partial<RunningTimer> = {},
): RunningTimer {
  return {
    entryId: 'entry-1',
    task: { id: TASK_A, number: 12, title: 'Смета' },
    startedAt: '2026-12-01T10:00:00.000Z',
    state,
    accumulatedSeconds: state === 'paused' ? 300 : 0,
    pausedAt: state === 'paused' ? '2026-12-01T10:05:00.000Z' : null,
    elapsedSeconds: state === 'paused' ? 300 : 0,
    ...overrides,
  };
}

function setup(timer: RunningTimer, updatedAt: number) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(tasksKeys.timer(), timer, { updatedAt });
  client.setQueryData<TaskDetail>(tasksKeys.detail(TASK_B), {
    id: TASK_B,
    number: 99,
    title: 'Новая задача',
  } as TaskDetail);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

interface TimerMutationCase {
  name: string;
  path: string;
  initialState: 'running' | 'paused';
  useHook: () => { mutate: () => void; isError: boolean };
}

describe('time-api: откат ошибки сохраняет dataUpdatedAt и не сбрасывает табло в 00:00:00', () => {
  it.each<TimerMutationCase>([
    {
      name: 'useStopTimer',
      path: '/api/v1/tasks/timer/stop',
      initialState: 'running',
      useHook: () => {
        const m = useStopTimer();
        return { mutate: () => m.mutate(), isError: m.isError };
      },
    },
    {
      name: 'usePauseTimer',
      path: '/api/v1/tasks/timer/pause',
      initialState: 'running',
      useHook: () => {
        const m = usePauseTimer();
        return { mutate: () => m.mutate(), isError: m.isError };
      },
    },
    {
      name: 'useStartTimer (переключение задачи)',
      path: `/api/v1/tasks/${TASK_B}/timer/start`,
      initialState: 'running',
      useHook: () => {
        const m = useStartTimer(TASK_B);
        return { mutate: () => m.mutate(), isError: m.isError };
      },
    },
    {
      name: 'useResumeTimer',
      path: '/api/v1/tasks/timer/resume',
      initialState: 'paused',
      useHook: () => {
        const m = useResumeTimer();
        return { mutate: () => m.mutate(), isError: m.isError };
      },
    },
  ])(
    '$name при 500 восстанавливает прежний dataUpdatedAt',
    async ({ path, initialState, useHook }) => {
      const now = Date.now();
      // Серверная база 0 с была записана 5 минут назад (для running) или 300 с (для paused):
      // при сбросе dataUpdatedAt в `now` табло running превратилось бы в 00:00:00.
      const initialUpdatedAt = now - 300_000;
      const initialTimer = makeTimer(initialState);
      server.use(
        http.post(path, () =>
          HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'fail' }, { status: 500 }),
        ),
        // Фоновый рефетч после onSettled тоже недоступен — проверяем именно откат onError.
        http.get('/api/v1/tasks/timer', () =>
          HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'fail' }, { status: 500 }),
        ),
      );
      const { client, wrapper } = setup(initialTimer, initialUpdatedAt);
      const { result } = renderHook(useHook, { wrapper });

      act(() => {
        result.current.mutate();
      });
      await waitFor(() => expect(result.current.isError).toBe(true));

      const state = client.getQueryState<RunningTimer | null>(tasksKeys.timer());
      expect(state?.data).toEqual(initialTimer);
      expect(state?.dataUpdatedAt).toBe(initialUpdatedAt);
      expect(timerElapsedSeconds(state!.data!, state!.dataUpdatedAt, now)).toBe(300);
    },
  );

  it('общий scope сериализует параллельные клики в разных виджетах таймера', async () => {
    const order: string[] = [];
    let releasePause!: () => void;
    server.use(
      http.post('/api/v1/tasks/timer/pause', async () => {
        order.push('pause:start');
        await new Promise<void>((resolve) => {
          releasePause = resolve;
        });
        order.push('pause:end');
        return HttpResponse.json(makeTimer('paused'));
      }),
      http.post('/api/v1/tasks/timer/stop', () => {
        order.push('stop:start');
        return new HttpResponse(null, { status: 204 });
      }),
      http.get('/api/v1/tasks/timer', () => HttpResponse.json(null)),
    );

    const { wrapper } = setup(makeTimer('running'), Date.now() - 10_000);
    const { result } = renderHook(() => ({ pause: usePauseTimer(), stop: useStopTimer() }), {
      wrapper,
    });

    act(() => {
      result.current.pause.mutate();
      result.current.stop.mutate();
    });

    await waitFor(() => expect(releasePause).toBeTypeOf('function'));
    // Пока pause не завершился, stop ждёт в очереди scope и не уходит на сервер.
    expect(order).toEqual(['pause:start']);

    await act(async () => {
      releasePause();
    });
    await waitFor(() => expect(result.current.stop.isSuccess).toBe(true));
    expect(order).toEqual(['pause:start', 'pause:end', 'stop:start']);
  });
});
