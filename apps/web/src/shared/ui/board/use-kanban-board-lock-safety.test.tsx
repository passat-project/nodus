// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  QueryClient,
  QueryClientProvider,
  type QueryClientProviderProps,
} from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DragEndEvent, DragOverEvent, DragStartEvent } from '@dnd-kit/core';
import type { TaskListItem, TaskStage } from '@nodus/contracts';

import { resetRecentInvalidations } from '../../api/task-invalidate.js';
import { resetTaskOverlay } from '../../api/task-overlay.js';
import { globalAxis } from '../../lib/board/kanban-board.js';
import { useKanbanBoard, type KanbanMoveVars } from './use-kanban-board.js';

/**
 * Независимые таймеры страховки замка на каждый `moveId` и удержание замка
 * при открытом интерактивном оверлее перехода/выбора цели.
 */

const A: TaskStage = { id: 'a', name: 'Новая', order: 0, systemState: 'backlog', color: 'neutral' };
const B: TaskStage = {
  id: 'b',
  name: 'В работе',
  order: 1,
  systemState: 'active',
  color: 'success',
};

const task = (id: string, stage: TaskStage, title = id): TaskListItem =>
  ({ id, number: 1, title, stage, personalStageId: null, parentId: null }) as TaskListItem;

function makeWrapper(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(
      QueryClientProvider,
      { client } satisfies QueryClientProviderProps,
      children,
    );
  };
}

const server = { a: [] as TaskListItem[], b: [] as TaskListItem[] };

function stubFeeds() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const items = String(input).includes('stage=a') ? server.a : server.b;
      return new Response(JSON.stringify({ items, nextCursor: null }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
}

type MoveOpts = { onError: () => void; onSettled: () => void };
type OnMoveMock = ReturnType<typeof vi.fn<(vars: KanbanMoveVars, opts: MoveOpts) => void>>;

function renderBoard(onMove: OnMoveMock, initialOverlay = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rendered = renderHook(
    ({ hasActiveOverlay }: { hasActiveOverlay: boolean }) =>
      useKanbanBoard({
        axis: globalAxis,
        stages: [A, B],
        queryKey: ['test-board-safety'],
        feedUrl: (stageId) => `/feed?stage=${stageId}`,
        onMove,
        hasActiveOverlay,
      }),
    { wrapper: makeWrapper(client), initialProps: { hasActiveOverlay: initialOverlay } },
  );
  return { rendered, client };
}

type Board = ReturnType<typeof renderBoard>;

async function dragToB(
  board: Board,
  taskId: string,
  onMove: OnMoveMock,
  callIndex: number,
): Promise<MoveOpts> {
  const { result } = board.rendered;
  await waitFor(() => expect(result.current.ready).toBe(true));
  act(() => {
    result.current.dndHandlers.onDragStart({
      active: { id: taskId },
    } as unknown as DragStartEvent);
  });
  const over = { id: 'b', rect: { top: 0, height: 100 } };
  act(() => {
    result.current.dndHandlers.onDragOver({
      active: { id: taskId, rect: { current: { translated: null } } },
      over,
    } as unknown as DragOverEvent);
  });
  act(() => {
    result.current.dndHandlers.onDragEnd({
      active: { id: taskId },
      over,
    } as unknown as DragEndEvent);
  });
  return onMove.mock.calls[callIndex]?.[1] as MoveOpts;
}

const refetchColumns = (client: QueryClient) =>
  act(async () => {
    await client.refetchQueries({ queryKey: ['test-board-safety', 'column'] });
    await new Promise((resolve) => setTimeout(resolve, 5));
  });

const columnOf = (board: Board, id: string) =>
  board.rendered.result.current.items.find((t) => t.id === id)?.stage.id;

describe('useKanbanBoard: независимый таймер страховки на каждый moveId', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resetTaskOverlay();
    resetRecentInvalidations();
    server.a = [];
    server.b = [];
  });

  it('таймаут первого зависшего переноса не сбрасывает замок второго активного переноса', async () => {
    server.a = [task('t1', A), task('t2', A)];
    stubFeeds();
    const safetyCallbacks: (() => void)[] = [];
    const schedule = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
      if (ms === 15_000) {
        safetyCallbacks.push(fn);
        return safetyCallbacks.length as unknown as ReturnType<typeof setTimeout>;
      }
      return schedule(fn, ms);
    }) as typeof setTimeout);
    vi.spyOn(globalThis, 'clearTimeout').mockImplementation(() => undefined);

    const onMove = vi.fn<(vars: KanbanMoveVars, opts: MoveOpts) => void>();
    const board = renderBoard(onMove);
    await dragToB(board, 't1', onMove, 0);
    // Ждём кадр rAF, чтобы сбросился анти-осциллятор `recentlyMoved` между двумя переносами.
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    const secondOpts = await dragToB(board, 't2', onMove, 1);
    expect(safetyCallbacks).toHaveLength(2);

    // Сработал таймаут только первого переноса — второй ещё в полёте, замок держится.
    act(() => {
      safetyCallbacks[0]?.();
    });
    server.a = [task('t1', A), task('t2', A, 't2-stale')];
    await refetchColumns(board.client);
    expect(columnOf(board, 't2')).toBe('b');

    // Завершается второй перенос — замок снимается и доска принимает свежие колонки.
    server.a = [task('t1', A)];
    server.b = [task('t2', B, 't2-server')];
    await act(async () => {
      secondOpts.onSettled();
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    await waitFor(() =>
      expect(board.rendered.result.current.items.find((t) => t.id === 't2')?.title).toBe(
        't2-server',
      ),
    );
  });

  it('при открытом оверлее перехода страховочный таймер не снимает замок преждевременно', async () => {
    server.a = [task('t1', A)];
    stubFeeds();
    const safetyCallbacks: (() => void)[] = [];
    const schedule = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
      if (ms === 15_000) {
        safetyCallbacks.push(fn);
        return safetyCallbacks.length as unknown as ReturnType<typeof setTimeout>;
      }
      return schedule(fn, ms);
    }) as typeof setTimeout);

    const onMove = vi.fn<(vars: KanbanMoveVars, opts: MoveOpts) => void>();
    const board = renderBoard(onMove, true);
    await dragToB(board, 't1', onMove, 0);
    expect(safetyCallbacks).toHaveLength(1);

    // Прошло 15 с, но окно перехода открыто — страховка перепланируется и замок не снимает.
    act(() => {
      safetyCallbacks[0]?.();
    });
    expect(safetyCallbacks).toHaveLength(2);
    server.a = [task('t1', A, 't1-server-old')];
    await refetchColumns(board.client);
    expect(columnOf(board, 't1')).toBe('b');

    // Оверлей закрылся (например, запрос завис без onSettled) — следующий тик страховки освобождает доску.
    board.rendered.rerender({ hasActiveOverlay: false });
    act(() => {
      safetyCallbacks[1]?.();
    });
    await refetchColumns(board.client);
    await waitFor(() => expect(columnOf(board, 't1')).toBe('a'));
  });
});
