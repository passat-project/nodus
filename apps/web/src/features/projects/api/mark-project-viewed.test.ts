// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiMock = vi.hoisted(() => vi.fn());
vi.mock('../../../shared/api-client.js', () => ({ api: apiMock }));

import { projectsKeys } from '../../../shared/api/projects-list.js';
import { useMarkProjectViewed } from './mark-project-viewed.js';

describe('useMarkProjectViewed (#1416)', () => {
  beforeEach(() => {
    apiMock.mockReset();
  });

  it('отправляет POST /projects/:id/view и инвалидирует счётчики проектов', async () => {
    apiMock.mockResolvedValue(undefined);
    const client = new QueryClient();
    const inv = vi.spyOn(client, 'invalidateQueries');
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children);

    renderHook(() => useMarkProjectViewed('proj-1'), { wrapper });

    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith('/projects/proj-1/view', { method: 'POST' }),
    );
    await waitFor(() => expect(inv).toHaveBeenCalledWith({ queryKey: projectsKeys.counters() }));
  });

  it('пропускает временные и пустые идентификаторы и глушит сетевые ошибки', () => {
    apiMock.mockRejectedValue(new Error('offline'));
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children);

    const { rerender, unmount } = renderHook(({ id }) => useMarkProjectViewed(id), {
      initialProps: { id: '' },
      wrapper,
    });
    expect(apiMock).not.toHaveBeenCalled();

    rerender({ id: 'proj-2' });
    unmount();
    expect(apiMock).toHaveBeenCalledWith('/projects/proj-2/view', { method: 'POST' });
  });
});
