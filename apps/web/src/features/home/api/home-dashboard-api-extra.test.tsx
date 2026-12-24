// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetSessionState } from '../../../shared/session-reset.js';

const apiMocks = vi.hoisted(() => ({
  api: vi.fn(),
  apiBlob: vi.fn(),
  apiUpload: vi.fn(),
}));

vi.mock('../../../shared/api-client.js', () => ({
  api: apiMocks.api,
  apiBlob: apiMocks.apiBlob,
  apiUpload: apiMocks.apiUpload,
}));

import {
  drilldownHomeWidget,
  exportHomeXlsx,
  uploadHomeMedia,
  useCopyHomeToMyReports,
} from './home-dashboard-api.js';

/** Создаёт QueryClientProvider для тестирования мутаций Главной. */
function makeWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidateSpy = vi.spyOn(qc, 'invalidateQueries');
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return { wrapper, invalidateSpy };
}

describe('home-dashboard-api (v2: drilldown, media, xlsx, copy)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('выполняет drilldownHomeWidget, uploadHomeMedia, exportHomeXlsx и useCopyHomeToMyReports', async () => {
    apiMocks.api.mockResolvedValue({ id: 'r-home' });
    apiMocks.apiUpload.mockResolvedValue({ fileId: 'f-1', url: '/signed' });
    apiMocks.apiBlob.mockResolvedValue({ blob: new Blob(['xlsx']), fileName: 'home.xlsx' });
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
    const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    vi.useFakeTimers();
    try {
      await drilldownHomeWidget({ entity: 'tasks' } as never);
      const uploaded = await uploadHomeMedia(new File(['img'], 'a.png', { type: 'image/png' }));
      await exportHomeXlsx({ widgetId: 'w1' });
      vi.advanceTimersByTime(1000);

      const { wrapper, invalidateSpy } = makeWrapper();
      const copyHook = renderHook(() => useCopyHomeToMyReports(), { wrapper });
      await copyHook.result.current.mutateAsync();

      expect(uploaded.fileId).toBe('f-1');
      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(createUrl).toHaveBeenCalled();
      expect(revokeUrl).toHaveBeenCalledWith('blob:mock');
      expect(invalidateSpy).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('exportHomeXlsx прерывается при resetSessionState без скачивания файла', async () => {
    let capturedSignal: AbortSignal | undefined;
    let resolveBlob!: (val: { blob: Blob; fileName: string }) => void;
    apiMocks.apiBlob.mockImplementationOnce(
      (_path: string, opts?: { signal?: AbortSignal }) =>
        new Promise<{ blob: Blob; fileName: string }>((resolve) => {
          capturedSignal = opts?.signal;
          resolveBlob = resolve;
        }),
    );
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const promise = exportHomeXlsx({ widgetId: 'w-secret' });
    expect(capturedSignal?.aborted).toBe(false);
    resetSessionState('user-a');
    expect(capturedSignal?.aborted).toBe(true);
    resolveBlob({ blob: new Blob(['xlsx']), fileName: 'home.xlsx' });

    await expect(promise).resolves.toBe('aborted');
    expect(clickSpy).not.toHaveBeenCalled();
    clickSpy.mockRestore();
  });
});
