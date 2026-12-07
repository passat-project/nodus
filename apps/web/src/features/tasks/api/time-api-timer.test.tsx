// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunningTimer, TaskDetail } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

/**
 * Пауза/продолжение таймера (#1049) — оптимистичные мутации канона I4:
 * табло замирает/продолжается с клика, до ответа сервера; ошибка откатывает
 * к снапшоту и показывает toast. Ответ сервера — точная замена кэша.
 */

const api = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));

vi.mock('../../../shared/api-client.js', () => ({
  api,
  ApiError: class ApiError extends Error {},
}));
vi.mock('sonner', () => ({ toast }));

import { tasksKeys } from '../../../shared/api/tasks-keys.js';
import { timerElapsedSeconds, usePauseTimer, useResumeTimer, useStartTimer } from './time-api.js';

const TASK_ID = '30000000-0000-4000-8000-000000000042';

function timerOf(state: 'running' | 'paused', elapsedSeconds: number): RunningTimer {
  return {
    entryId: '50000000-0000-4000-8000-000000000001',
    task: { id: TASK_ID, number: 42, title: 'Разводка электрики' },
    startedAt: new Date().toISOString(),
    state,
    accumulatedSeconds: elapsedSeconds,
    pausedAt: state === 'paused' ? new Date().toISOString() : null,
    elapsedSeconds,
  };
}

function wrapper(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, { client }, children);
  };
}

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { client };
}

/** Контролируемый deferred — канон детерминированного теста оптимистичных мутаций. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const readTimer = (client: QueryClient) =>
  client.getQueryData<RunningTimer | null>(tasksKeys.timer());

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('usePauseTimer (#1049)', () => {
  it('оптимистично замирает на видимом числе, ответ сервера заменяет кэш, toast успеха', async () => {
    const { client } = setup();
    // Таймер записан в кэш 10 секунд назад с базой 100 — на табло ~110.
    const seed = timerOf('running', 100);
    client.setQueryData(tasksKeys.timer(), seed);
    const written = client.getQueryState(tasksKeys.timer())!.dataUpdatedAt;
    // «Прошло» 10 секунд с записи кэша — видимое время 110.
    vi.spyOn(Date, 'now').mockReturnValue(written + 10_000);

    const server = deferred<RunningTimer>();
    api.mockReturnValue(server.promise);

    const { result } = renderHook(() => usePauseTimer(), { wrapper: wrapper(client) });
    await act(async () => {
      result.current.mutate();
    });

    // Запрос ушёл на endpoint паузы без тела.
    expect(api).toHaveBeenCalledWith('/tasks/timer/pause', { method: 'POST' });
    // Кэш перевёрнут ДО ответа: пауза на видимых 110 секундах, не на базе 100.
    const optimistic = readTimer(client)!;
    expect(optimistic.state).toBe('paused');
    expect(optimistic.elapsedSeconds).toBe(110);
    expect(optimistic.pausedAt).not.toBeNull();

    // Ответ сервера — точная замена (сервер знает своё accumulated).
    const confirmed = { ...timerOf('paused', 111), accumulatedSeconds: 111 };
    await act(async () => {
      server.resolve(confirmed);
      await server.promise.catch(() => undefined);
    });
    await waitFor(() => expect(readTimer(client)).toEqual(confirmed));
    expect(toast.success).toHaveBeenCalledWith(ui.tasks.timerPaused);
  });

  it('ошибка откатывает к тикающему таймеру и показывает toast', async () => {
    const { client } = setup();
    const seed = timerOf('running', 100);
    client.setQueryData(tasksKeys.timer(), seed);

    const server = deferred<RunningTimer>();
    api.mockReturnValue(server.promise);

    const { result } = renderHook(() => usePauseTimer(), { wrapper: wrapper(client) });
    await act(async () => {
      result.current.mutate();
    });
    expect(readTimer(client)?.state).toBe('paused');

    await act(async () => {
      server.reject(new Error('network'));
      await server.promise.catch(() => undefined);
    });
    await waitFor(() => expect(readTimer(client)).toEqual(seed));
    expect(toast.error).toHaveBeenCalled();
  });
});

describe('useResumeTimer (#1049)', () => {
  it('оптимистично продолжает от замороженной базы, ответ сервера заменяет кэш', async () => {
    const { client } = setup();
    const seed = timerOf('paused', 115);
    client.setQueryData(tasksKeys.timer(), seed);

    const server = deferred<RunningTimer>();
    api.mockReturnValue(server.promise);

    const { result } = renderHook(() => useResumeTimer(), { wrapper: wrapper(client) });
    await act(async () => {
      result.current.mutate();
    });

    expect(api).toHaveBeenCalledWith('/tasks/timer/resume', { method: 'POST' });
    const optimistic = readTimer(client)!;
    expect(optimistic.state).toBe('running');
    expect(optimistic.pausedAt).toBeNull();
    // База НЕ сбрасывается: тикание продолжается от замороженных 115.
    expect(optimistic.elapsedSeconds).toBe(115);
    // Новый сегмент — с момента клика: startedAt позже исходного.
    expect(Date.parse(optimistic.startedAt)).toBeGreaterThanOrEqual(Date.parse(seed.startedAt));

    const confirmed = timerOf('running', 115);
    await act(async () => {
      server.resolve(confirmed);
      await server.promise.catch(() => undefined);
    });
    await waitFor(() => expect(readTimer(client)).toEqual(confirmed));
    expect(toast.success).toHaveBeenCalledWith(ui.tasks.timerResumed);
  });

  it('ошибка откатывает к паузе и показывает toast', async () => {
    const { client } = setup();
    const seed = timerOf('paused', 115);
    client.setQueryData(tasksKeys.timer(), seed);

    const server = deferred<RunningTimer>();
    api.mockReturnValue(server.promise);

    const { result } = renderHook(() => useResumeTimer(), { wrapper: wrapper(client) });
    await act(async () => {
      result.current.mutate();
    });
    expect(readTimer(client)?.state).toBe('running');

    await act(async () => {
      server.reject(new Error('network'));
      await server.promise.catch(() => undefined);
    });
    await waitFor(() => expect(readTimer(client)).toEqual(seed));
    expect(toast.error).toHaveBeenCalled();
  });

  it('на мобильном экране не показывает зелёный toast при паузе и продолжении (#1283)', async () => {
    const origMatchMedia = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn().mockReturnValue({ matches: true }),
    });
    try {
      const { client } = setup();
      client.setQueryData(tasksKeys.timer(), timerOf('running', 50));
      api
        .mockResolvedValueOnce(timerOf('paused', 50))
        .mockResolvedValueOnce(timerOf('running', 50));

      const pause = renderHook(() => usePauseTimer(), { wrapper: wrapper(client) });
      await act(async () => {
        await pause.result.current.mutateAsync();
      });

      const resume = renderHook(() => useResumeTimer(), { wrapper: wrapper(client) });
      await act(async () => {
        await resume.result.current.mutateAsync();
      });

      expect(toast.success).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: origMatchMedia,
      });
    }
  });
});

describe('useStartTimer: форма оптимистичной записи (#1049)', () => {
  it('кладёт в кэш полную запись таймера: running с нулевой базой', async () => {
    const { client } = setup();
    client.setQueryData(tasksKeys.detail(TASK_ID), {
      id: TASK_ID,
      number: 42,
      title: 'Разводка электрики',
    } as TaskDetail);

    const server = deferred<RunningTimer>();
    api.mockReturnValue(server.promise);

    const { result } = renderHook(() => useStartTimer(TASK_ID), { wrapper: wrapper(client) });
    await act(async () => {
      result.current.mutate();
    });

    const optimistic = readTimer(client)!;
    expect(optimistic.state).toBe('running');
    expect(optimistic.elapsedSeconds).toBe(0);
    expect(optimistic.accumulatedSeconds).toBe(0);
    expect(optimistic.pausedAt).toBeNull();
    expect(optimistic.task.number).toBe(42);
  });
});

describe('timerElapsedSeconds (#1049): табло без сравнения часов клиента и сервера', () => {
  it('running: серверная база + дрейф от записи кэша по клиентским часам', () => {
    const timer = timerOf('running', 100);
    const writtenAt = 1_000_000;
    // Прошло 10 клиентских секунд с записи кэша — табло 110.
    expect(timerElapsedSeconds(timer, writtenAt, writtenAt + 10_000)).toBe(110);
  });

  it('paused: база заморожена, время клиента не влияет', () => {
    const timer = timerOf('paused', 100);
    const writtenAt = 1_000_000;
    expect(timerElapsedSeconds(timer, writtenAt, writtenAt + 60_000)).toBe(100);
  });

  it('переходный бэкенд без полей паузы — фолбэк к startedAt', () => {
    const legacy = {
      entryId: 'e',
      task: { id: 't', number: 1, title: 't' },
      startedAt: new Date(900_000).toISOString(),
    } as RunningTimer;
    expect(timerElapsedSeconds(legacy, 0, 990_000)).toBe(90);
  });

  it('отрицательный дрейф (кэш «из будущего») не уводит табло в минус', () => {
    const timer = timerOf('running', 100);
    expect(timerElapsedSeconds(timer, 1_000_000, 999_000)).toBe(100);
  });
});
