// @vitest-environment jsdom
import { createElement, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaskListItem, WorkflowTransition } from '@nodus/contracts';

const { apiMock } = vi.hoisted(() => ({ apiMock: vi.fn() }));
vi.mock('../../../shared/api-client.js', () => ({ api: apiMock }));

import { computeAllowedDropColumns, useKanbanDropTargets } from './use-kanban-drop-targets.js';

/** Создаёт минимальное описание перехода до целевой стадии. */
const transitionTo = (toStageId: string): WorkflowTransition =>
  ({ id: `tr-${toStageId}`, toStageId }) as WorkflowTransition;

afterEach(() => {
  apiMock.mockReset();
});

describe('computeAllowedDropColumns', () => {
  const columns = [
    { id: 'col-new', stageIds: ['s-new'] },
    { id: 'col-work', stageIds: ['s-work'] },
    { id: 'col-review', stageIds: ['s-review'] },
    { id: 'col-done', stageIds: ['s-done-1', 's-done-2'] },
  ];

  it('разрешает исходную колонку и колонки доступных переходов, остальные исключает', () => {
    const allowed = computeAllowedDropColumns(
      's-new',
      [transitionTo('s-work'), transitionTo('s-done-2')],
      columns,
    );

    expect([...allowed]).toEqual(['col-new', 'col-work', 'col-done']);
    expect(allowed.has('col-review')).toBe(false);
  });

  it('при пустом списке переходов оставляет разрешённой только исходную колонку', () => {
    const allowed = computeAllowedDropColumns('s-review', [], columns);

    expect([...allowed]).toEqual(['col-review']);
  });
});

describe('useKanbanDropTargets', () => {
  const columns = [
    { id: 'col-new', stageIds: ['s-new'] },
    { id: 'col-work', stageIds: ['s-work'] },
    { id: 'col-done', stageIds: ['s-done'] },
  ] as never;

  it('подгружает переходы активной карточки и возвращает разрешённые колонки сброса', async () => {
    apiMock.mockResolvedValueOnce([transitionTo('s-work')]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children);
    const activeTask = {
      id: 'task-1',
      stage: { id: 's-new' },
    } as unknown as TaskListItem;

    const { result } = renderHook(() => useKanbanDropTargets(activeTask, columns), { wrapper });

    await waitFor(() => expect(result.current).not.toBeNull());
    expect(apiMock).toHaveBeenCalledWith('/tasks/task-1/transitions');
    expect([...result.current!]).toEqual(['col-new', 'col-work']);
  });
});
