// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkflowDetail, WorkflowLayout } from '@nodus/contracts';

const { saveWorkflowLayout, toastError } = vi.hoisted(() => ({
  saveWorkflowLayout:
    vi.fn<(id: string, layout: WorkflowLayout) => Promise<{ layout: WorkflowLayout }>>(),
  toastError: vi.fn(),
}));

vi.mock('../api/automation-api.js', () => ({ saveWorkflowLayout }));
vi.mock('sonner', () => ({ toast: { error: toastError } }));

import { useRouteDocStore } from './route-doc-store.js';
import { flushLayoutAutosave, useLayoutAutosave } from './use-layout-autosave.js';

const WF_ID = '00000000-0000-4000-8000-0000000000aa';
const S1 = '00000000-0000-4000-8000-000000000001';
const S2 = '00000000-0000-4000-8000-000000000002';

function workflowDetail(): WorkflowDetail {
  return {
    id: WF_ID,
    typeIds: ['00000000-0000-4000-8000-0000000000bb'],
    version: 1,
    publishedAt: null,
    publishedBy: null,
    document: {
      stages: [
        {
          id: S1,
          code: 'new',
          name: 'Новый',
          color: 'neutral',
          systemState: 'backlog',
          outcome: null,
          resultIssued: false,
          isInitial: true,
          sortOrder: 0,
        },
        {
          id: S2,
          code: 'work',
          name: 'В работе',
          color: 'success',
          systemState: 'active',
          outcome: null,
          resultIssued: false,
          isInitial: false,
          sortOrder: 1,
        },
      ],
      transitions: [],
      layout: {
        stages: { [S1]: { x: 0, y: 0 }, [S2]: { x: 300, y: 0 } },
        transitions: {},
      },
    },
    stageEntityCounts: {},
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return createElement(QueryClientProvider, { client }, children);
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  useRouteDocStore.getState().load(workflowDetail());
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useLayoutAutosave: сериализация запросов и повтор после сбоя', () => {
  it('сериализует PUT /layout через inFlightRef и досылает свежие правки после завершения первого запроса', async () => {
    const first = deferred<{ layout: WorkflowLayout }>();
    const second = deferred<{ layout: WorkflowLayout }>();
    saveWorkflowLayout
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);

    renderHook(() => useLayoutAutosave(WF_ID, true), { wrapper });

    // Первое перемещение и ручной flush: уходит первый PUT.
    act(() => {
      useRouteDocStore.getState().setStagePosition(S2, { x: 400, y: 100 });
    });
    const flushOne = flushLayoutAutosave(WF_ID);
    expect(saveWorkflowLayout).toHaveBeenCalledTimes(1);
    expect(saveWorkflowLayout.mock.calls[0]?.[1].stages[S2]).toEqual({ x: 400, y: 100 });

    // Пока первый запрос в полёте, двигаем статус снова и вызываем повторный flush.
    act(() => {
      useRouteDocStore.getState().setStagePosition(S2, { x: 520, y: 240 });
    });
    const flushTwo = flushLayoutAutosave(WF_ID);
    // Параллельный PUT не стартует, пока не завершится первый.
    expect(saveWorkflowLayout).toHaveBeenCalledTimes(1);

    await act(async () => {
      first.resolve({ layout: saveWorkflowLayout.mock.calls[0]![1] });
      await Promise.resolve();
    });

    // После завершения первого запускается второй с актуальной раскладкой.
    expect(saveWorkflowLayout).toHaveBeenCalledTimes(2);
    expect(saveWorkflowLayout.mock.calls[1]?.[1].stages[S2]).toEqual({ x: 520, y: 240 });

    await act(async () => {
      second.resolve({ layout: saveWorkflowLayout.mock.calls[1]![1] });
      await Promise.all([flushOne, flushTwo]);
    });
    expect(useRouteDocStore.getState().baseline.layout?.stages[S2]).toEqual({ x: 520, y: 240 });
  });

  it('после сбоя сети cleanup при размонтировании перечитывает несохранённое и переотправляет раскладку', async () => {
    saveWorkflowLayout
      .mockRejectedValueOnce(new Error('network'))
      .mockImplementationOnce(async (_id, layout) => ({ layout }));

    const view = renderHook(() => useLayoutAutosave(WF_ID, true), { wrapper });

    act(() => {
      useRouteDocStore.getState().setStagePosition(S2, { x: 640, y: 80 });
    });

    await act(async () => {
      await flushLayoutAutosave(WF_ID);
    });
    expect(saveWorkflowLayout).toHaveBeenCalledTimes(1);
    expect(toastError).toHaveBeenCalledTimes(1);
    // Сбой сети не зацикливает запросы, но baseline остался прежним.
    expect(useRouteDocStore.getState().baseline.layout?.stages[S2]).toEqual({ x: 300, y: 0 });

    // При размонтировании cleanup перечитывает unsaved() и отправляет раскладку повторно.
    await act(async () => {
      view.unmount();
      await Promise.resolve();
    });
    expect(saveWorkflowLayout).toHaveBeenCalledTimes(2);
    expect(saveWorkflowLayout.mock.calls[1]?.[1].stages[S2]).toEqual({ x: 640, y: 80 });
  });

  it('не зацикливает PUT /layout при расхождении серверного result.layout (удалённый/добавленный элемент)', async () => {
    vi.useFakeTimers();
    const S3 = '00000000-0000-4000-8000-000000000003';
    // Сервер вернул раскладку другой версии: удалён S2, добавлен S3.
    saveWorkflowLayout.mockResolvedValue({
      layout: { stages: { [S1]: { x: 0, y: 0 }, [S3]: { x: 900, y: 0 } }, transitions: {} },
    });

    renderHook(() => useLayoutAutosave(WF_ID, true), { wrapper });

    act(() => {
      useRouteDocStore.getState().setStagePosition(S2, { x: 500, y: 50 });
    });

    await act(async () => {
      await flushLayoutAutosave(WF_ID);
    });
    expect(saveWorkflowLayout).toHaveBeenCalledTimes(1);

    // Дебаунс-таймер не шлёт бесконечные повторы той же раскладки.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(saveWorkflowLayout).toHaveBeenCalledTimes(1);
  });

  it('изолирует очереди по workflowId при переключении маршрута во время активного PUT', async () => {
    const WF_B = '00000000-0000-4000-8000-0000000000cc';
    const SB1 = '00000000-0000-4000-8000-000000000011';
    const first = deferred<{ layout: WorkflowLayout }>();
    const second = deferred<{ layout: WorkflowLayout }>();
    saveWorkflowLayout
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);

    const view = renderHook(({ id }) => useLayoutAutosave(id, true), {
      initialProps: { id: WF_ID },
      wrapper,
    });

    act(() => {
      useRouteDocStore.getState().setStagePosition(S2, { x: 450, y: 20 });
    });
    const flushA = flushLayoutAutosave(WF_ID);
    expect(saveWorkflowLayout).toHaveBeenCalledWith(WF_ID, expect.anything());

    // Переключаемся на маршрут B, пока PUT по A ещё летит.
    act(() => {
      useRouteDocStore.getState().load({
        ...workflowDetail(),
        id: WF_B,
        document: {
          stages: [
            {
              id: SB1,
              code: 'new',
              name: 'B1',
              color: 'neutral',
              systemState: 'backlog',
              outcome: null,
              resultIssued: false,
              isInitial: true,
              sortOrder: 0,
            },
          ],
          transitions: [],
          layout: { stages: { [SB1]: { x: 0, y: 0 } }, transitions: {} },
        },
      });
    });
    view.rerender({ id: WF_B });

    act(() => {
      useRouteDocStore.getState().setStagePosition(SB1, { x: 777, y: 88 });
    });
    const flushB = flushLayoutAutosave(WF_B);

    // Второй PUT ушёл строго на WF_B (не на WF_ID), не блокируясь чужим inFlight.
    expect(saveWorkflowLayout).toHaveBeenCalledTimes(2);
    expect(saveWorkflowLayout.mock.calls[1]?.[0]).toBe(WF_B);
    expect(saveWorkflowLayout.mock.calls[1]?.[1].stages[SB1]).toEqual({ x: 777, y: 88 });

    await act(async () => {
      first.resolve({ layout: saveWorkflowLayout.mock.calls[0]![1] });
      second.resolve({ layout: saveWorkflowLayout.mock.calls[1]![1] });
      await Promise.all([flushA, flushB]);
    });
    expect(saveWorkflowLayout).toHaveBeenCalledTimes(2);
  });
});
