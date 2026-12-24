// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Paginated, TaskDetail, TaskResult } from '@nodus/contracts';

import { tasksKeys } from '../../../shared/api/tasks-keys.js';
import {
  useDeleteTaskResult,
  useSaveTaskResult,
  useTaskResultsPages,
  useUpdateTaskResult,
} from './task-results-api.js';

const mockApi = vi.fn();

vi.mock('../../../shared/api-client.js', () => ({
  api: (...args: unknown[]) => mockApi(...args),
  ApiError: class extends Error {
    code = 'ERROR';
  },
}));

const RES_1: TaskResult = {
  id: '11111111-1111-4111-8111-111111111111',
  text: 'Первый итог',
  messageIds: [],
  attachmentIds: [],
  fileIds: [],
  files: [],
  author: { id: 'u1', displayName: 'Иван', avatarUrl: null },
  createdAt: '2026-12-24T12:00:00.000Z',
  updatedAt: null,
  canEdit: true,
  canDelete: true,
};

const RES_2: TaskResult = {
  ...RES_1,
  id: '22222222-2222-4222-8222-222222222222',
  text: 'Второй итог',
  createdAt: '2026-12-24T13:00:00.000Z',
};

function makeWrapper(qc: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
}

describe('task-results-api (#1848)', () => {
  beforeEach(() => {
    mockApi.mockReset();
  });

  it('useTaskResultsPages загружает курсорные страницы без потолка 50', async () => {
    mockApi
      .mockResolvedValueOnce({
        items: [RES_2],
        nextCursor: 'cur-1',
      } satisfies Paginated<TaskResult>)
      .mockResolvedValueOnce({ items: [RES_1], nextCursor: null } satisfies Paginated<TaskResult>);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useTaskResultsPages('t1', true), {
      wrapper: makeWrapper(qc),
    });

    await waitFor(() => expect(result.current.data?.pages).toHaveLength(1));
    expect(result.current.hasNextPage).toBe(true);

    await act(async () => {
      await result.current.fetchNextPage();
    });
    await waitFor(() => expect(result.current.data?.pages).toHaveLength(2));
    expect(mockApi).toHaveBeenLastCalledWith('/tasks/t1/results?limit=50&cursor=cur-1');
  });

  it('useSaveTaskResult, useUpdateTaskResult и useDeleteTaskResult синхронно обновляют detail и список', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData<TaskDetail>(tasksKeys.detail('t1'), {
      id: 't1',
      result: RES_1,
      resultsCount: 1,
    } as unknown as TaskDetail);
    qc.setQueryData(tasksKeys.results('t1'), {
      pages: [{ items: [RES_1], nextCursor: null }],
      pageParams: [null],
    });

    mockApi.mockResolvedValueOnce(RES_2);
    const { result: saveHook } = renderHook(() => useSaveTaskResult('t1'), {
      wrapper: makeWrapper(qc),
    });
    await act(async () => {
      await saveHook.current.mutateAsync({ text: 'Второй итог' });
    });
    expect(qc.getQueryData<TaskDetail>(tasksKeys.detail('t1'))?.resultsCount).toBe(2);
    expect(qc.getQueryData<TaskDetail>(tasksKeys.detail('t1'))?.result?.id).toBe(RES_2.id);

    const updatedRes: TaskResult = { ...RES_2, text: 'Обновлённый итог' };
    mockApi.mockResolvedValueOnce(updatedRes);
    const { result: updateHook } = renderHook(() => useUpdateTaskResult('t1'), {
      wrapper: makeWrapper(qc),
    });
    await act(async () => {
      await updateHook.current.mutateAsync({
        resultId: RES_2.id,
        body: { text: 'Обновлённый итог' },
      });
    });
    expect(qc.getQueryData<TaskDetail>(tasksKeys.detail('t1'))?.result?.text).toBe(
      'Обновлённый итог',
    );

    mockApi.mockResolvedValueOnce({ result: RES_1, resultsCount: 1 });
    const { result: deleteHook } = renderHook(() => useDeleteTaskResult('t1'), {
      wrapper: makeWrapper(qc),
    });
    await act(async () => {
      await deleteHook.current.mutateAsync(RES_2.id);
    });
    expect(qc.getQueryData<TaskDetail>(tasksKeys.detail('t1'))?.result?.id).toBe(RES_1.id);
    expect(qc.getQueryData<TaskDetail>(tasksKeys.detail('t1'))?.resultsCount).toBe(1);
  });
});
