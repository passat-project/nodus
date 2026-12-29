// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OfficeSession, OfficeVersionList } from '@nodus/contracts';

const mockApi = vi.fn();

vi.mock('../api-client.js', () => ({
  api: (...args: unknown[]) => mockApi(...args),
}));

import { officeKeys, useFileView, useOfficeSession, useOfficeVersions } from './api.js';
import { ViewerHostProvider, useViewerHost } from './viewer-host.js';
import { useViewerStore, type ViewerTarget } from './viewer-store.js';

/** Тестовый потребитель контекста ViewerHostProvider. */
function HostConsumer({
  videoTarget,
  pdfTarget,
}: {
  videoTarget: ViewerTarget;
  pdfTarget: ViewerTarget;
}) {
  const host = useViewerHost();
  return (
    <div data-embedded={String(host.embedded)}>
      <button type="button" onClick={() => host.open(videoTarget)}>
        open-video
      </button>
      <button type="button" onClick={() => host.open(pdfTarget)}>
        open-pdf
      </button>
    </div>
  );
}

describe('ViewerHostProvider и shared/files/api', () => {
  beforeEach(() => {
    mockApi.mockReset();
    useViewerStore.getState().close();
  });

  afterEach(() => {
    cleanup();
    useViewerStore.getState().close();
  });

  it('ViewerHostProvider уводит video/mp4 с url в глобальный стор, а application/pdf — в локальный open', () => {
    const localOpen = vi.fn();
    const videoTarget: ViewerTarget = {
      fileId: 'vid-1',
      name: 'demo.mp4',
      mime: 'video/mp4',
      size: 5000,
      url: '/files/vid-1',
    };
    const pdfTarget: ViewerTarget = {
      fileId: 'pdf-1',
      name: 'spec.pdf',
      mime: 'application/pdf',
      size: 3000,
      url: '/files/pdf-1',
    };

    render(
      <ViewerHostProvider open={localOpen}>
        <HostConsumer videoTarget={videoTarget} pdfTarget={pdfTarget} />
      </ViewerHostProvider>,
    );

    screen.getByRole('button', { name: 'open-video' }).click();
    expect(useViewerStore.getState().target).toEqual(videoTarget);
    expect(localOpen).not.toHaveBeenCalled();

    screen.getByRole('button', { name: 'open-pdf' }).click();
    expect(localOpen).toHaveBeenCalledTimes(1);
    expect(localOpen).toHaveBeenCalledWith(pdfTarget);
  });

  it('ViewerHostProvider с embedded={false} передаёт options.background и не закрывает витрину (#2012)', () => {
    const localOpen = vi.fn();
    const pdfTarget: ViewerTarget = {
      fileId: 'pdf-bg',
      name: 'plan.pdf',
      mime: 'application/pdf',
      size: 2048,
      url: '/files/pdf-bg',
    };
    function BgConsumer() {
      const host = useViewerHost();
      return (
        <button
          type="button"
          data-embedded={String(host.embedded)}
          onClick={() => host.open(pdfTarget, { background: true })}
        >
          open-bg
        </button>
      );
    }
    render(
      <ViewerHostProvider open={localOpen} embedded={false}>
        <BgConsumer />
      </ViewerHostProvider>,
    );
    const btn = screen.getByRole('button', { name: 'open-bg' });
    expect(btn.getAttribute('data-embedded')).toBe('false');
    btn.click();
    expect(localOpen).toHaveBeenCalledWith(pdfTarget, { background: true });
  });

  it('useViewerHost вне провайдера возвращает embedded: false и глобальный open', () => {
    const { result } = renderHook(() => useViewerHost());
    expect(result.current.embedded).toBe(false);

    const pdfTarget: ViewerTarget = {
      fileId: 'pdf-2',
      name: 'a.pdf',
      mime: 'application/pdf',
      size: 100,
      url: '/files/pdf-2',
    };
    result.current.open(pdfTarget);
    expect(useViewerStore.getState().target).toEqual(pdfTarget);
  });

  it('officeKeys формирует ключи session (с version и без) и versions', () => {
    expect(officeKeys.session('f-1', 'view')).toEqual([
      'files',
      'f-1',
      'office-session',
      'view',
      'latest',
    ]);
    expect(officeKeys.session('f-1', 'edit', 1)).toEqual([
      'files',
      'f-1',
      'office-session',
      'edit',
      1,
    ]);
    expect(officeKeys.versions('f-1')).toEqual(['files', 'f-1', 'versions']);
  });

  it('useOfficeSession с version=1 и useOfficeVersions вызывают нужные эндпоинты', async () => {
    const sessionData = {
      fileId: 'f-1',
      version: 1,
      mode: 'view',
      canEdit: false,
    } as OfficeSession;
    const versionsData: OfficeVersionList = {
      items: [
        {
          version: 1,
          size: 512,
          mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          createdAt: '2026-12-01T09:00:00.000Z',
          url: '/files/f-1?v=1',
        },
      ],
    };

    mockApi.mockResolvedValueOnce(sessionData).mockResolvedValueOnce(versionsData);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );

    const { result: sessionHook } = renderHook(() => useOfficeSession('f-1', 'view', true, 1), {
      wrapper,
    });
    const { result: versionsHook } = renderHook(() => useOfficeVersions('f-1', true), { wrapper });

    await waitFor(() => {
      expect(sessionHook.current.isSuccess).toBe(true);
      expect(versionsHook.current.isSuccess).toBe(true);
    });

    expect(mockApi).toHaveBeenCalledWith('/files/f-1/office-session?mode=view&version=1');
    expect(mockApi).toHaveBeenCalledWith('/files/f-1/versions');
    expect(sessionHook.current.data).toEqual(sessionData);
    expect(versionsHook.current.data).toEqual(versionsData);
  });

  it('useFileView кодирует fileId и запрашивает /files/:id/view (#2012)', async () => {
    const viewData = {
      id: 'f/1',
      name: 'doc.pdf',
      mime: 'application/pdf',
      size: 100,
      url: '/api/v1/files/f/1/content',
      previewKind: 'pdf',
      pdfUrl: null,
    };
    mockApi.mockResolvedValueOnce(viewData);

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(() => useFileView('f/1'), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(mockApi).toHaveBeenCalledWith('/files/f%2F1/view', {
      signal: expect.any(AbortSignal),
    });
    expect(result.current.data).toEqual(viewData);
  });
});
