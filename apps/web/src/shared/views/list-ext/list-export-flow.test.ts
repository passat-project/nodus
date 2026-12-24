// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';

const { apiMock, toastMock } = vi.hoisted(() => ({
  apiMock: vi.fn(),
  toastMock: {
    loading: vi.fn(() => 'toast-1'),
    success: vi.fn(),
    error: vi.fn(),
    dismiss: vi.fn(),
  },
}));

vi.mock('../../api-client.js', () => ({ api: apiMock }));
vi.mock('sonner', () => ({ toast: toastMock }));

import { resetSessionState } from '../../session-reset.js';
import { createListExport } from './list-export-flow.js';
import { useListExportAction } from './use-list-export-action.js';

/** Проверки отмены фоновой выгрузки CSV при сбросе сессии (W10-04). */
describe('list-export-flow session isolation (W10-04)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    apiMock.mockReset();
    toastMock.loading.mockClear();
    toastMock.success.mockClear();
    toastMock.error.mockClear();
    toastMock.dismiss.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('resetSessionState мгновенно прерывает поллинг выгрузки без повторных запросов', async () => {
    apiMock.mockResolvedValueOnce({ status: 'queued', exportId: 'exp-1' });

    const promise = createListExport({
      entity: 'task',
      scope: { kind: 'journal' },
      columns: [],
      filter: [],
      sort: [],
    });

    await Promise.resolve();
    await Promise.resolve();
    resetSessionState('user-a');

    const result = await promise;
    expect(result).toEqual({ kind: 'aborted' });

    await vi.advanceTimersByTimeAsync(10_000);
    expect(apiMock).toHaveBeenCalledTimes(1);
  });

  it('useListExportAction при сбросе сессии снимает тост загрузки и не запускает скачивание', async () => {
    apiMock.mockResolvedValueOnce({ status: 'queued', exportId: 'exp-2' });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const { result } = renderHook(() => useListExportAction());
    const actionPromise = result.current({
      entity: 'task',
      scope: { kind: 'journal' },
      columns: [],
      filter: [],
      sort: [],
    });

    await Promise.resolve();
    await Promise.resolve();
    resetSessionState('user-a');
    await actionPromise;

    expect(clickSpy).not.toHaveBeenCalled();
    expect(toastMock.dismiss).toHaveBeenCalledWith('toast-1');
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(toastMock.error).not.toHaveBeenCalled();
    clickSpy.mockRestore();
  });
});
