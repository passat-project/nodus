// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { ui } from '@nodus/contracts';

const { toastMock } = vi.hoisted(() => ({
  toastMock: {
    message: vi.fn(() => 'toast-xlsx'),
    success: vi.fn(),
    error: vi.fn(),
    dismiss: vi.fn(),
  },
}));

vi.mock('sonner', () => ({ toast: toastMock }));

import { nextSessionEpoch } from './session-epoch.js';
import { useSessionXlsxExport } from './use-session-xlsx-export.js';

/** Проверки единого хука выгрузки `.xlsx`: дедупликация, тосты и изоляция эпохи сессии. */
describe('useSessionXlsxExport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('показывает тост успеха и блокирует параллельный дубль до завершения запроса', async () => {
    let resolveRun!: (v: 'done' | 'aborted') => void;
    const execute = vi.fn(
      () =>
        new Promise<'done' | 'aborted'>((resolve) => {
          resolveRun = resolve;
        }),
    );

    const { result } = renderHook(() => useSessionXlsxExport(execute));

    let firstPromise!: Promise<void>;
    act(() => {
      firstPromise = result.current.exportXlsx?.({ period: '30d' }) ?? Promise.resolve();
      void result.current.exportXlsx?.({ period: '30d' });
    });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(result.current.exportPending).toBe(true);

    await act(async () => {
      resolveRun('done');
      await firstPromise;
    });
    expect(result.current.exportPending).toBe(false);
    expect(toastMock.success).toHaveBeenCalledWith(ui.reports.header.exportedToast, {
      id: 'toast-xlsx',
    });
  });

  it('снимает тост без success/error при отмене или смене эпохи сессии', async () => {
    const executeAborted = vi.fn(async () => 'aborted' as const);
    const { result, rerender } = renderHook(({ fn }) => useSessionXlsxExport(fn), {
      initialProps: { fn: executeAborted as () => Promise<'done' | 'aborted'> },
    });

    await act(async () => {
      await result.current.exportXlsx?.();
    });
    expect(toastMock.dismiss).toHaveBeenCalledWith('toast-xlsx');
    expect(toastMock.success).not.toHaveBeenCalled();

    vi.clearAllMocks();
    const executeErrorAfterReset = vi.fn(async () => {
      nextSessionEpoch();
      throw new Error('aborted by reset');
    });
    rerender({ fn: executeErrorAfterReset });
    await act(async () => {
      await result.current.exportXlsx?.();
    });
    expect(toastMock.dismiss).toHaveBeenCalledWith('toast-xlsx');
    expect(toastMock.error).not.toHaveBeenCalled();

    vi.clearAllMocks();
    const executeNormalError = vi.fn(async () => {
      throw new Error('500');
    });
    rerender({ fn: executeNormalError });
    await act(async () => {
      await result.current.exportXlsx?.();
    });
    expect(toastMock.error).toHaveBeenCalledWith(ui.reports.header.exportError, {
      id: 'toast-xlsx',
    });
  });
});
