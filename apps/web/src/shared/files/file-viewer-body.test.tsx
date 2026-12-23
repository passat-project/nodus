// @vitest-environment jsdom
import { useEffect } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui, type OfficeConfig, type OfficeSession } from '@nodus/contracts';

import { FileViewerBody } from './file-viewer-body.js';
import type { ViewerTarget } from './viewer-store.js';

/** Управляемые моки хуков офисного API и счётчики монтирований. */
const mockUseOfficeConfig = vi.fn<() => { data: OfficeConfig | undefined }>();
const mockUseOfficeSession = vi.fn();
const mockApiFetch = vi.fn();
let officeMountCount = 0;

vi.mock('../api-client.js', () => ({
  api: (...args: unknown[]) => mockApiFetch(...args),
}));

vi.mock('./api.js', () => ({
  officeKeys: {
    config: ['files', 'office-config'] as const,
    session: (fileId: string, mode: string, version?: number | null, theme?: string) => [
      'files',
      fileId,
      'office-session',
      mode,
      version ?? 'latest',
      ...(theme ? [theme] : []),
    ],
  },
  useOfficeConfig: () => mockUseOfficeConfig(),
  useOfficeSession: (...args: unknown[]) => mockUseOfficeSession(...args),
}));

vi.mock('./use-office-session-theme.js', () => ({
  useOfficeSessionTheme: () => 'light',
}));

vi.mock('./office-viewer.jsx', () => ({
  OfficeViewer: (props: {
    onOutdated: () => void;
    onEngineError: () => void;
    onFullscreen?: () => void;
  }) => {
    useEffect(() => {
      officeMountCount += 1;
    }, []);
    return (
      <div data-testid="mock-office-viewer">
        <button type="button" onClick={props.onOutdated}>
          office-outdated
        </button>
        <button type="button" onClick={props.onEngineError}>
          office-error
        </button>
        {props.onFullscreen ? (
          <button type="button" onClick={props.onFullscreen}>
            office-fullscreen
          </button>
        ) : null}
      </div>
    );
  },
}));

vi.mock('./pdf-viewer.js', () => ({
  PdfViewer: (props: {
    url: string;
    fileName: string;
    onFailed?: () => void;
    onFullscreen?: () => void;
  }) => (
    <div data-testid="mock-pdf-viewer" data-url={props.url} data-file-name={props.fileName}>
      {props.onFailed ? (
        <button type="button" onClick={props.onFailed}>
          pdf-fail
        </button>
      ) : null}
      {props.onFullscreen ? (
        <button type="button" onClick={props.onFullscreen}>
          pdf-fullscreen
        </button>
      ) : null}
    </div>
  ),
}));

vi.mock('./media-viewer.jsx', () => ({
  MediaViewer: ({ onFullscreen }: { onFullscreen?: () => void }) => (
    <div data-testid="mock-media-viewer">
      {onFullscreen ? (
        <button type="button" onClick={onFullscreen}>
          media-fullscreen
        </button>
      ) : null}
    </div>
  ),
}));

vi.mock('./text-viewer.js', () => ({
  TextViewer: () => <div data-testid="mock-text-viewer" />,
}));

/** Базовая офисная сессия для сценариев с OfficeViewer. */
const sampleSession: OfficeSession = {
  fileId: '00000000-0000-4000-8000-000000000020',
  name: 'Отчёт.docx',
  mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  size: 2048,
  version: 1,
  mode: 'view',
  canEdit: true,
  documentType: 'word',
  document: {
    fileType: 'docx',
    key: 'report-key-v1',
    title: 'Отчёт.docx',
    url: 'https://api.local/files/20/content',
    permissions: { edit: false, download: true, print: true },
  },
  editorConfig: {
    mode: 'view',
    lang: 'ru',
    callbackUrl: 'https://api.local/files/20/callback',
    user: { id: 'u-1', name: 'Иван Петров' },
    customization: {
      forcesave: true,
      compactHeader: true,
      about: false,
      feedback: false,
      plugins: false,
    },
  },
  token: 'jwt-header.jwt-payload.jwt-signature',
};

/** Фабрика целевого файла просмотрщика с дефолтными полями. */
function makeTarget(overrides: Partial<ViewerTarget> = {}): ViewerTarget {
  return {
    fileId: '00000000-0000-4000-8000-000000000020',
    name: 'Отчёт.docx',
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    size: 2048,
    url: '/files/20',
    ...overrides,
  };
}

/** Оборачивает тестируемый компонент в свежий QueryClientProvider. */
function renderBody(props: Parameters<typeof FileViewerBody>[0]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <FileViewerBody {...props} />
    </QueryClientProvider>,
  );
}

describe('FileViewerBody — переходы состояний и проброс колбэков', () => {
  beforeEach(() => {
    officeMountCount = 0;
    mockApiFetch.mockReset();
    mockUseOfficeConfig.mockReturnValue({
      data: { enabled: true, editEnabled: true, maxViewBytes: 50_000_000 },
    });
    mockUseOfficeSession.mockReturnValue({
      data: sampleSession,
      isPending: false,
      isError: false,
      refetch: vi.fn().mockResolvedValue({ data: sampleSession }),
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('ветка onOutdated: размонтирует OfficeViewer на время refetch() и монтирует заново после завершения', async () => {
    let resolveRefetch: (() => void) | undefined;
    const refetch = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveRefetch = resolve;
        }),
    );
    mockUseOfficeSession.mockReturnValue({
      data: sampleSession,
      isPending: false,
      isError: false,
      refetch,
    });

    renderBody({ target: makeTarget() });
    expect(screen.getByTestId('mock-office-viewer')).toBeTruthy();
    expect(officeMountCount).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: 'office-outdated' }));

    expect(refetch).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('mock-office-viewer')).toBeNull();
    expect(screen.getByRole('status')).toBeTruthy();

    await act(async () => {
      resolveRefetch?.();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByTestId('mock-office-viewer')).toBeTruthy();
    });
    expect(officeMountCount).toBe(2);
  });

  it('ветка pdfFallback && !pdfFailed: открывает PDF-копию и при onFailed переходит к карточке скачивания', async () => {
    mockUseOfficeConfig.mockReturnValue({
      data: { enabled: false, editEnabled: false, maxViewBytes: 50_000_000 },
    });
    const onFullscreen = vi.fn();

    renderBody({
      target: makeTarget({ pdfUrl: '/files/20.pdf' }),
      onFullscreen,
    });

    const pdfViewer = await screen.findByTestId('mock-pdf-viewer');
    expect(pdfViewer.dataset.url).toBe('/files/20.pdf');
    expect(pdfViewer.dataset.fileName).toBe('Отчёт.docx.pdf');

    fireEvent.click(screen.getByRole('button', { name: 'pdf-fullscreen' }));
    expect(onFullscreen).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'pdf-fail' }));
    expect(screen.queryByTestId('mock-pdf-viewer')).toBeNull();
    expect(screen.getByText(ui.files.officeUnavailable)).toBeTruthy();
    const downloadLink = screen.getByRole('link', { name: ui.files.download });
    expect(downloadLink.getAttribute('href')).toBe('/files/20');
  });

  it('пробрасывает onFullscreen в office, pdf, media и рендерит кнопку в text только при наличии колбэка', async () => {
    const onFullscreen = vi.fn();

    const first = renderBody({ target: makeTarget(), onFullscreen });
    fireEvent.click(screen.getByRole('button', { name: 'office-fullscreen' }));
    expect(onFullscreen).toHaveBeenCalledTimes(1);
    first.unmount();

    const second = renderBody({
      target: makeTarget({ name: 'схема.pdf', mime: 'application/pdf', url: '/files/s.pdf' }),
      onFullscreen,
    });
    await screen.findByTestId('mock-pdf-viewer');
    fireEvent.click(screen.getByRole('button', { name: 'pdf-fullscreen' }));
    expect(onFullscreen).toHaveBeenCalledTimes(2);
    // При ошибке основного PDF-вьюера возвращается карточка скачивания.
    fireEvent.click(screen.getByRole('button', { name: 'pdf-fail' }));
    expect(screen.getByText(ui.files.downloadOnlyTitle)).toBeTruthy();
    second.unmount();

    const third = renderBody({
      target: makeTarget({ name: 'фото.png', mime: 'image/png', url: '/files/p.png' }),
      onFullscreen,
    });
    fireEvent.click(screen.getByRole('button', { name: 'media-fullscreen' }));
    expect(onFullscreen).toHaveBeenCalledTimes(3);
    third.unmount();

    const fourth = renderBody({
      target: makeTarget({ name: 'лог.txt', mime: 'text/plain', url: '/files/l.txt' }),
      onFullscreen,
    });
    fireEvent.click(screen.getByRole('button', { name: ui.files.fullscreen }));
    expect(onFullscreen).toHaveBeenCalledTimes(4);
    fourth.unmount();

    renderBody({
      target: makeTarget({ name: 'лог.txt', mime: 'text/plain', url: '/files/l.txt' }),
    });
    expect(screen.getByTestId('mock-text-viewer')).toBeTruthy();
    expect(screen.queryByRole('button', { name: ui.files.fullscreen })).toBeNull();
  });

  it('при onEngineError уведомляет хост и переключается на pdfFallback при его наличии', async () => {
    const onEngineError = vi.fn();
    renderBody({
      target: makeTarget({ pdfUrl: '/files/fallback.pdf' }),
      onEngineError,
    });

    fireEvent.click(screen.getByRole('button', { name: 'office-error' }));

    expect(onEngineError).toHaveBeenCalledTimes(1);
    const pdfViewer = await screen.findByTestId('mock-pdf-viewer');
    expect(pdfViewer.dataset.url).toBe('/files/fallback.pdf');
  });
});
