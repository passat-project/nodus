// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { projectsKeys } from '../../../shared/api/projects-list.js';
import {
  useExecuteProjectTransition,
  usePressProjectAction,
  useProjectActions,
  useProjectTransitions,
} from './project-transitions-api.js';

const apiMock = vi.fn();
const toastSuccess = vi.fn();
const toastApiError = vi.fn();

vi.mock('../../../shared/api-client.js', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}));
vi.mock('sonner', () => ({
  toast: { success: (...args: unknown[]) => toastSuccess(...args) },
}));
vi.mock('../../../shared/api/error-toast.js', () => ({
  toastApiError: (...args: unknown[]) => toastApiError(...args),
}));

function makeWrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

describe('project-transitions-api (#856)', () => {
  afterEach(() => cleanup());

  it('читает переходы/действия и обновляет кэш проекта при выполнении перехода и действия', async () => {
    apiMock.mockReset();
    toastSuccess.mockReset();
    toastApiError.mockReset();

    apiMock.mockImplementation(async (url: string) => {
      if (url === '/projects/p1/transitions') return [{ id: 'tr-1', name: 'В проектирование' }];
      if (url === '/projects/p1/actions') return [{ id: 'act-1', name: 'Уведомить' }];
      return {
        project: { id: 'p1', name: 'Договор', stage: { name: 'Проектирование' } },
      };
    });

    const { client, wrapper } = makeWrapper();

    const { result: trQuery } = renderHook(() => useProjectTransitions('p1', true), { wrapper });
    const { result: actQuery } = renderHook(() => useProjectActions('p1', true), { wrapper });
    await waitFor(() => expect(trQuery.current.isSuccess).toBe(true));
    await waitFor(() => expect(actQuery.current.isSuccess).toBe(true));

    const { result: execTr } = renderHook(() => useExecuteProjectTransition('p1'), { wrapper });
    await execTr.current.mutateAsync({
      transition: { id: 'tr-1', name: 'В проектирование' } as never,
      body: {},
    });
    expect(client.getQueryData(projectsKeys.detail('p1'))).toMatchObject({ id: 'p1' });
    expect(toastSuccess).toHaveBeenCalledTimes(1);

    const { result: pressAct } = renderHook(() => usePressProjectAction('p1'), { wrapper });
    await pressAct.current.mutateAsync({
      action: { id: 'act-1', name: 'Уведомить' } as never,
      body: {},
    });
    expect(toastSuccess).toHaveBeenCalledTimes(2);

    apiMock.mockRejectedValueOnce(new Error('409'));
    await expect(
      pressAct.current.mutateAsync({ action: { id: 'act-1' } as never, body: {} }),
    ).rejects.toThrow();
    expect(toastApiError).toHaveBeenCalled();
  });
});
