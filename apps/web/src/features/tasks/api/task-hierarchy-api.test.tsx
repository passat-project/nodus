// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  taskHierarchyStrings,
  ErrorCode,
  errorMessages,
  ui,
  type Paginated,
  type TaskRelation,
} from '@nodus/contracts';

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../../../shared/api-client.js', () => ({
  api: mocks.api,
  ApiError: class ApiError extends Error {
    code: string;
    status: number;
    constructor(code: string, message: string, status: number) {
      super(message);
      this.code = code;
      this.status = status;
    }
  },
}));

vi.mock('sonner', () => ({
  toast: {
    success: mocks.toastSuccess,
    warning: mocks.toastWarning,
    error: mocks.toastError,
  },
}));

import { ApiError } from '../../../shared/api-client.js';
import { tasksKeys } from '../../../shared/api/tasks-keys.js';
import {
  useAddTaskRelations,
  useAttachSubtasks,
  useRemoveTaskRelation,
  useReparentTask,
  useTaskPickerSearch,
} from './task-hierarchy-api.js';

/** Создаёт чистый QueryClient и обёртку-провайдер для хуков. */
function makeWrapper() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return { qc, wrapper };
}

afterEach(() => {
  vi.useRealTimers();
  mocks.api.mockReset();
  mocks.toastSuccess.mockReset();
  mocks.toastWarning.mockReset();
  mocks.toastError.mockReset();
});

describe('useTaskPickerSearch (#1965)', () => {
  it('запрашивает /tasks?scope=all с параметрами projectId и search после дебаунса', async () => {
    mocks.api.mockResolvedValue({ items: [], nextCursor: null });
    const { wrapper } = makeWrapper();
    const { rerender } = renderHook(
      ({ query }: { query: string }) =>
        useTaskPickerSearch({ query, projectId: 'p-1', enabled: true }),
      { initialProps: { query: '' }, wrapper },
    );

    await waitFor(() => expect(mocks.api).toHaveBeenCalledTimes(1));
    expect(mocks.api.mock.calls[0]?.[0]).toContain('scope=all');
    expect(mocks.api.mock.calls[0]?.[0]).toContain('projectId=p-1');

    rerender({ query: '  кровля  ' });
    await waitFor(() => expect(mocks.api).toHaveBeenCalledTimes(2));
    expect(mocks.api.mock.calls[1]?.[0]).toContain('search=%D0%BA%D1%80%D0%BE%D0%B2%D0%BB%D1%8F');
  });
});

describe('useReparentTask (#1965)', () => {
  it('вызывает PATCH, показывает тосты при смене и откреплении и пробрасывает ошибку', async () => {
    const { qc, wrapper } = makeWrapper();
    const onSuccess = vi.fn();
    const branchSeed = {
      root: {
        id: 'r',
        number: 1,
        title: 'R',
        hidden: false,
        systemState: 'active',
        stageColor: 'info',
        stageName: 'В работе',
        children: [
          {
            id: 't-1',
            number: 2,
            title: 'A',
            hidden: false,
            systemState: 'active',
            stageColor: 'info',
            stageName: 'В работе',
            children: [],
          },
          {
            id: 'p-1',
            number: 3,
            title: 'B',
            hidden: false,
            systemState: 'active',
            stageColor: 'info',
            stageName: 'В работе',
            children: [],
          },
        ],
      },
    };
    qc.setQueryData(tasksKeys.branch('r'), branchSeed);
    qc.setQueryData(tasksKeys.detail('t-1'), {
      id: 't-1',
      parentId: 'r',
      parentNumber: 1,
      parentTitle: 'R',
    });
    let rejectDeferred!: (err: unknown) => void;
    mocks.api
      .mockResolvedValueOnce({ id: 't-1' })
      .mockResolvedValueOnce({ id: 't-1' })
      .mockImplementationOnce(() => new Promise((_res, rej) => (rejectDeferred = rej)));

    const { result } = renderHook(() => useReparentTask({ onSuccess }), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ taskId: 't-1', parentId: 'p-1', previousParentId: 'r' });
    });
    expect(mocks.api).toHaveBeenCalledWith('/tasks/t-1', {
      method: 'PATCH',
      body: { parentId: 'p-1' },
    });
    expect(mocks.toastSuccess).toHaveBeenCalledWith(taskHierarchyStrings.parentUpdated);
    expect(onSuccess).toHaveBeenCalledWith({ taskId: 't-1', nextParentId: 'p-1' });

    await act(async () => {
      await result.current.mutateAsync({ taskId: 't-1', parentId: null, previousParentId: 'p-1' });
    });
    expect(mocks.toastSuccess).toHaveBeenCalledWith(taskHierarchyStrings.parentDetached);

    // Детерминированная проверка оптимистичности (I4): кэш меняется ДО ответа сервера и откатывается при reject.
    qc.setQueryData(tasksKeys.branch('r'), branchSeed);
    qc.setQueryData(tasksKeys.detail('t-1'), {
      id: 't-1',
      parentId: 'r',
      parentNumber: 1,
      parentTitle: 'R',
    });
    let pendingPromise!: Promise<unknown>;
    act(() => {
      pendingPromise = result.current
        .mutateAsync({ taskId: 't-1', parentId: null, previousParentId: 'r' })
        .catch(() => undefined);
    });
    await waitFor(() =>
      expect(
        qc.getQueryData<{ parentId: string | null }>(tasksKeys.detail('t-1'))?.parentId,
      ).toBeNull(),
    );
    expect(
      qc.getQueryData<typeof branchSeed>(tasksKeys.branch('r'))?.root.children.map((c) => c.id),
    ).toEqual(['p-1']);
    await act(async () => {
      rejectDeferred(new ApiError(ErrorCode.TASK_CLOSED_REPARENT, 'closed', 409));
      await pendingPromise;
    });
    expect(qc.getQueryData<{ parentId: string | null }>(tasksKeys.detail('t-1'))?.parentId).toBe(
      'r',
    );
    expect(
      qc.getQueryData<typeof branchSeed>(tasksKeys.branch('r'))?.root.children.map((c) => c.id),
    ).toEqual(['t-1', 'p-1']);
    expect(mocks.toastError).toHaveBeenCalledWith(errorMessages[ErrorCode.TASK_CLOSED_REPARENT]);
  });
});

describe('useAttachSubtasks (#1965)', () => {
  it('обрабатывает полный успех (1 и несколько), частичный сбой и полный отказ', async () => {
    const { wrapper } = makeWrapper();
    const { result } = renderHook(() => useAttachSubtasks('p-1'), { wrapper });

    mocks.api.mockResolvedValueOnce({ id: 'c-1' });
    await act(async () => {
      await result.current.mutateAsync(['c-1']);
    });
    expect(mocks.toastSuccess).toHaveBeenCalledWith(taskHierarchyStrings.subtaskAttachedOne);

    mocks.api.mockResolvedValueOnce({ id: 'c-2' }).mockResolvedValueOnce({ id: 'c-3' });
    await act(async () => {
      await result.current.mutateAsync(['c-2', 'c-3']);
    });
    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      `${taskHierarchyStrings.subtaskAttachedMany} 2`,
    );

    mocks.api
      .mockResolvedValueOnce({ id: 'c-4' })
      .mockRejectedValueOnce(new ApiError(ErrorCode.TASK_PARENT_CLOSED, 'closed', 409));
    await act(async () => {
      await result.current.mutateAsync(['c-4', 'c-5']);
    });
    expect(mocks.toastWarning).toHaveBeenCalledWith(
      `${taskHierarchyStrings.subtaskAttachPartial} 1`,
      expect.objectContaining({ description: errorMessages[ErrorCode.TASK_PARENT_CLOSED] }),
    );

    mocks.api.mockRejectedValueOnce(new Error('network'));
    await act(async () => {
      await result.current.mutateAsync(['c-6']);
    });
    expect(mocks.toastError).toHaveBeenCalledWith(ui.common.saveError);
  });
});

describe('useAddTaskRelations и useRemoveTaskRelation (#1965)', () => {
  it('добавляет 1/несколько связей, предупреждает при частичном сбое и откатывает оптимистичное удаление', async () => {
    const { qc, wrapper } = makeWrapper();
    const page: Paginated<TaskRelation> = {
      items: [
        {
          id: 'rel-1',
          kind: 'relates',
          direction: 'out',
          task: { id: 't-2', number: 2, title: 'Связанная' },
        },
      ],
      nextCursor: null,
    };

    const addHook = renderHook(() => useAddTaskRelations('t-1'), { wrapper });
    mocks.api.mockResolvedValueOnce(page);
    await act(async () => {
      await addHook.result.current.mutateAsync({ toTaskIds: ['t-2'], kind: 'relates' });
    });
    expect(qc.getQueryData(tasksKeys.relations('t-1'))).toEqual(page);
    expect(mocks.toastSuccess).toHaveBeenCalledWith(taskHierarchyStrings.relationAddedOne);

    mocks.api.mockResolvedValueOnce(page).mockRejectedValueOnce(new Error('boom'));
    await act(async () => {
      await addHook.result.current.mutateAsync({ toTaskIds: ['t-2', 't-3'], kind: 'blocks' });
    });
    expect(mocks.toastWarning).toHaveBeenCalled();

    mocks.api.mockRejectedValueOnce(new ApiError(ErrorCode.FORBIDDEN, 'forbidden', 403));
    await act(async () => {
      await addHook.result.current
        .mutateAsync({ toTaskIds: ['t-4'], kind: 'blocks' })
        .catch(() => undefined);
    });
    expect(mocks.toastError).toHaveBeenCalledWith(errorMessages[ErrorCode.FORBIDDEN]);

    // Детерминированное оптимистичное удаление: запись исчезает ДО ответа сервера и возвращается при отказе (I4).
    const removeHook = renderHook(() => useRemoveTaskRelation('t-1'), { wrapper });
    let rejectRemove!: (err: unknown) => void;
    mocks.api.mockImplementationOnce(() => new Promise((_res, rej) => (rejectRemove = rej)));
    let pendingRemove!: Promise<unknown>;
    act(() => {
      pendingRemove = removeHook.result.current
        .mutateAsync({ relationId: 'rel-1', otherTaskId: 't-2' })
        .catch(() => undefined);
    });
    await waitFor(() =>
      expect(
        qc.getQueryData<Paginated<TaskRelation>>(tasksKeys.relations('t-1'))?.items,
      ).toHaveLength(0),
    );
    await act(async () => {
      rejectRemove(new Error('fail'));
      await pendingRemove;
    });
    expect(
      qc.getQueryData<Paginated<TaskRelation>>(tasksKeys.relations('t-1'))?.items,
    ).toHaveLength(1);

    mocks.api.mockResolvedValueOnce(undefined);
    await act(async () => {
      await removeHook.result.current.mutateAsync({ relationId: 'rel-1', otherTaskId: 't-2' });
    });
    expect(mocks.toastSuccess).toHaveBeenCalledWith(taskHierarchyStrings.relationRemoved);
  });
});
