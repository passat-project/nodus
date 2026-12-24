// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  QueryClient,
  QueryClientProvider,
  type QueryClientProviderProps,
} from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Paginated, TaskListItem, TaskStage } from '@nodus/contracts';
import { toast } from 'sonner';

import { globalAxis } from '../../lib/board/kanban-board.js';
import { useKanbanBoard } from './use-kanban-board.js';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

/**
 * Догрузка `loadMore` в `useKanbanFeeds`: отмена через `AbortController` при
 * смене `boardSignature` и unmount, отбрасывание устаревшей страницы и
 * дедупликация карточек по `Set` ID.
 */

const STAGE_A: TaskStage = {
  id: 'a',
  name: 'Новая',
  order: 0,
  systemState: 'backlog',
  color: 'neutral',
};

const makeTask = (id: string, title = id): TaskListItem =>
  ({ id, number: 1, title, stage: STAGE_A, personalStageId: null, parentId: null }) as TaskListItem;

function jsonResponse(body: Paginated<TaskListItem>): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function makeWrapper(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(
      QueryClientProvider,
      { client } satisfies QueryClientProviderProps,
      children,
    );
  };
}

describe('useKanbanFeeds: AbortController, сверка boardSignature и дедупликация в loadMore', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('отменяет летящий loadMore при смене фильтра (boardSignature) и отбрасывает запоздалую страницу', async () => {
    const loadMoreSignals: AbortSignal[] = [];
    let releaseOldPage!: () => void;

    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('cursor=c-old')) {
          if (init?.signal) loadMoreSignals.push(init.signal);
          // Имитируем запоздалый ответ, пришедший уже после смены фильтра.
          return new Promise<Response>((resolve) => {
            releaseOldPage = () =>
              resolve(jsonResponse({ items: [makeTask('stale-item')], nextCursor: null }));
          });
        }
        if (url.includes('filter=new')) {
          return Promise.resolve(jsonResponse({ items: [makeTask('new-1')], nextCursor: null }));
        }
        return Promise.resolve(jsonResponse({ items: [makeTask('old-1')], nextCursor: 'c-old' }));
      }),
    );

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result, rerender } = renderHook(
      ({ filter }: { filter: string }) =>
        useKanbanBoard({
          axis: globalAxis,
          stages: [STAGE_A],
          queryKey: ['board', filter],
          feedUrl: (stageId, cursor) =>
            `/feed?filter=${filter}&stage=${stageId}${cursor ? `&cursor=${cursor}` : ''}`,
          onMove: vi.fn(),
        }),
      { wrapper: makeWrapper(client), initialProps: { filter: 'old' } },
    );

    await waitFor(() => expect(result.current.synced).toBe(true));
    act(() => result.current.loadMore('a'));
    await waitFor(() => expect(loadMoreSignals).toHaveLength(1));
    expect(loadMoreSignals[0]?.aborted).toBe(false);

    // Смена фильтра меняет boardSignature — предыдущий loadMore получает abort().
    rerender({ filter: 'new' });
    await waitFor(() => expect(loadMoreSignals[0]?.aborted).toBe(true));
    await waitFor(() => expect(result.current.items.map((t) => t.id)).toEqual(['new-1']));

    // Запоздалая страница старого фильтра не должна попасть на новую доску.
    await act(async () => {
      releaseOldPage();
      await Promise.resolve();
    });
    expect(result.current.items.map((t) => t.id)).toEqual(['new-1']);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('отменяет летящий loadMore на unmount без тоста ошибки', async () => {
    let signal: AbortSignal | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('cursor=c1')) {
          signal = init?.signal ?? undefined;
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('Aborted', 'AbortError')),
            );
          });
        }
        return Promise.resolve(jsonResponse({ items: [makeTask('t1')], nextCursor: 'c1' }));
      }),
    );

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result, unmount } = renderHook(
      () =>
        useKanbanBoard({
          axis: globalAxis,
          stages: [STAGE_A],
          queryKey: ['board-unmount'],
          feedUrl: (stageId, cursor) =>
            `/feed?stage=${stageId}${cursor ? `&cursor=${cursor}` : ''}`,
          onMove: vi.fn(),
        }),
      { wrapper: makeWrapper(client) },
    );

    await waitFor(() => expect(result.current.synced).toBe(true));
    act(() => result.current.loadMore('a'));
    await waitFor(() => expect(signal).toBeDefined());
    expect(signal?.aborted).toBe(false);

    unmount();
    expect(signal?.aborted).toBe(true);
    await Promise.resolve();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('дедуплицирует карточки по Set ID при конкатенации страниц (и дубли внутри самой страницы)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('cursor=c1')) {
          return Promise.resolve(
            jsonResponse({
              items: [makeTask('t1'), makeTask('t2'), makeTask('t2'), makeTask('t3')],
              nextCursor: null,
            }),
          );
        }
        return Promise.resolve(jsonResponse({ items: [makeTask('t1')], nextCursor: 'c1' }));
      }),
    );

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(
      () =>
        useKanbanBoard({
          axis: globalAxis,
          stages: [STAGE_A],
          queryKey: ['board-dedup'],
          feedUrl: (stageId, cursor) =>
            `/feed?stage=${stageId}${cursor ? `&cursor=${cursor}` : ''}`,
          onMove: vi.fn(),
        }),
      { wrapper: makeWrapper(client) },
    );

    await waitFor(() => expect(result.current.synced).toBe(true));
    act(() => result.current.loadMore('a'));
    await waitFor(() => expect(result.current.items.map((t) => t.id)).toEqual(['t1', 't2', 't3']));
  });
});
