// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiMock = vi.hoisted(() => vi.fn());
vi.mock('../../../shared/api-client.js', () => ({ api: apiMock }));

import { tasksKeys } from '../../../shared/api/tasks-keys.js';
import { useMarkTaskViewed } from './mark-task-viewed.js';

describe('useMarkTaskViewed (#1416)', () => {
  beforeEach(() => {
    apiMock.mockReset();
  });

  it('отправляет POST /tasks/:id/view и инвалидирует счётчики задач', async () => {
    apiMock.mockResolvedValue(undefined);
    const client = new QueryClient();
    const inv = vi.spyOn(client, 'invalidateQueries');
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children);

    renderHook(() => useMarkTaskViewed('task-1'), { wrapper });

    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith('/tasks/task-1/view', { method: 'POST' }),
    );
    await waitFor(() => expect(inv).toHaveBeenCalledWith({ queryKey: tasksKeys.counters() }));
  });

  it('пропускает временные и пустые идентификаторы и глушит сетевые ошибки', () => {
    apiMock.mockRejectedValue(new Error('offline'));
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children);

    const { rerender, unmount } = renderHook(({ id }) => useMarkTaskViewed(id), {
      initialProps: { id: 'temp-1' },
      wrapper,
    });
    expect(apiMock).not.toHaveBeenCalled();

    rerender({ id: 'task-2' });
    unmount();
    expect(apiMock).toHaveBeenCalledWith('/tasks/task-2/view', { method: 'POST' });
  });
});
