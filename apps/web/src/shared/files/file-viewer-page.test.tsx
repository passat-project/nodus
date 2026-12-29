// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui, type FileViewResponse, type OfficeConfig, type OfficeSession } from '@nodus/contracts';
import { TooltipProvider } from '@nodus/ui/components/tooltip';

const mockApi = vi.fn();
const mockNavigate = vi.fn();
const mockParams = vi.fn<() => { fileId?: string }>(() => ({ fileId: 'file-1' }));
const mockSearch = vi.fn<() => { page?: string | number }>(() => ({}));
const mockIsDesktopShell = vi.fn(() => false);
const mockSetPortalTabTitle = vi.fn();
const mockSetBrowserTitle = vi.fn();
const mockIsTabHiddenInActivity = vi.fn(() => false);
const mockViewerBody = vi.fn(
  ({
    target,
    mode,
    isTabActive,
  }: {
    target: { fileId: string; initialPage?: number };
    mode: string;
    isTabActive?: boolean;
  }) => (
    <div
      data-testid="file-viewer-body"
      data-file-id={target.fileId}
      data-mode={mode}
      data-page={target.initialPage ?? ''}
      data-active={String(isTabActive)}
    />
  ),
);

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mockNavigate,
  useParams: () => mockParams(),
  useSearch: () => mockSearch(),
}));

vi.mock('../api-client.js', () => ({
  api: (...args: unknown[]) => mockApi(...args),
}));

vi.mock('../desktop/desktop-bridge.js', () => ({
  isDesktopShell: () => mockIsDesktopShell(),
}));

vi.mock('../lib/tab-bridge.js', () => ({
  setPortalTabTitle: (...args: unknown[]) => mockSetPortalTabTitle(...args),
}));

vi.mock('../chat/unread-title.js', () => ({
  setBrowserDocumentTitleOverride: (...args: unknown[]) => mockSetBrowserTitle(...args),
}));

vi.mock('../lib/tab-scoped-store.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/tab-scoped-store.js')>();
  return {
    ...actual,
    isTabHiddenInActivity: () => mockIsTabHiddenInActivity(),
  };
});

vi.mock('./file-viewer-body.js', async () => {
  const actual =
    await vi.importActual<typeof import('./file-viewer-body.js')>('./file-viewer-body.js');
  return {
    ...actual,
    FileViewerBody: (props: Parameters<typeof mockViewerBody>[0]) => mockViewerBody(props),
  };
});

import { useAuthStore } from '../auth-store.js';
import { TabContextProvider } from '../lib/tab-context.js';
import { clearAllTabDirtyAndDispose, isTabDirty } from '../lib/tab-dirty-registry.js';
import { FileViewerPage } from './file-viewer-page.js';

const OFFICE_CONFIG: OfficeConfig = {
  enabled: true,
  editEnabled: true,
  maxViewBytes: 52_428_800,
};

function renderPage(uiNode: ReactNode, tabId = 'tab-file-1') {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <TabContextProvider tabId={tabId} isActive>
          {uiNode}
        </TabContextProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

describe('FileViewerPage (/files/$fileId, #2012)', () => {
  beforeEach(() => {
    mockApi.mockReset();
    mockNavigate.mockReset();
    mockParams.mockReset().mockReturnValue({ fileId: 'file-1' });
    mockSearch.mockReset().mockReturnValue({});
    mockIsDesktopShell.mockReset().mockReturnValue(false);
    mockSetPortalTabTitle.mockReset();
    mockSetBrowserTitle.mockReset();
    mockIsTabHiddenInActivity.mockReset().mockReturnValue(false);
    mockViewerBody.mockClear();
    clearAllTabDirtyAndDispose();
    useAuthStore.setState({
      user: {
        id: 'u-1',
        email: 'a@example.com',
        displayName: 'Иван Петров',
        permissions: ['chat.read'],
        modules: ['chat'],
      } as never,
    });
  });

  afterEach(() => {
    cleanup();
    clearAllTabDirtyAndDispose();
  });

  it('загружает PDF, передаёт ?page=4 и выставляет заголовок вкладки браузера', async () => {
    mockSearch.mockReturnValue({ page: '4' });
    const fileData: FileViewResponse = {
      id: 'file-1',
      name: 'Проект-2026.pdf',
      mime: 'application/pdf',
      size: 120_000,
      url: '/api/v1/files/file-1/content',
      previewKind: 'pdf',
      pdfUrl: null,
    };
    mockApi.mockImplementation(async (path: string) => {
      if (path === '/files/office-config') return OFFICE_CONFIG;
      if (path === '/files/file-1/view') return fileData;
      throw new Error(`unexpected ${path}`);
    });

    const view = renderPage(<FileViewerPage />);

    await waitFor(() => {
      expect(screen.getByText('Проект-2026.pdf')).toBeTruthy();
    });
    const body = screen.getByTestId('file-viewer-body');
    expect(body.getAttribute('data-file-id')).toBe('file-1');
    expect(body.getAttribute('data-page')).toBe('4');
    expect(mockSetBrowserTitle).toHaveBeenCalledWith('Проект-2026.pdf');

    view.unmount();
    expect(mockSetBrowserTitle).toHaveBeenLastCalledWith(null);
  });

  it('в десктопе ставит заголовок вкладки, переключает ONLYOFFICE в edit и держит dirty в Activity', async () => {
    mockIsDesktopShell.mockReturnValue(true);
    const fileData: FileViewResponse = {
      id: 'doc-1',
      name: 'Смета.xlsx',
      mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      size: 45_000,
      url: '/api/v1/files/doc-1/content',
      previewKind: 'office',
      pdfUrl: null,
    };
    const session: OfficeSession = {
      fileId: 'doc-1',
      name: 'Смета.xlsx',
      mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      size: 45_000,
      version: 3,
      mode: 'view',
      canEdit: true,
      documentType: 'cell',
      document: {
        fileType: 'xlsx',
        key: 'k-3',
        title: 'Смета.xlsx',
        url: 'http://ds/f',
        permissions: { edit: true, download: true, print: true },
      },
      editorConfig: {
        mode: 'view',
        lang: 'ru',
        callbackUrl: 'http://api/cb',
        user: { id: 'u-1', name: 'Иван' },
        customization: {
          forcesave: true,
          compactHeader: true,
          about: false,
          feedback: false,
          plugins: false,
        },
      },
      token: 'jwt',
    };
    mockParams.mockReturnValue({ fileId: 'doc-1' });
    mockApi.mockImplementation(async (path: string) => {
      if (path === '/files/office-config') return OFFICE_CONFIG;
      if (path === '/files/doc-1/view') return fileData;
      if (path.startsWith('/files/doc-1/office-session')) {
        return { ...session, mode: path.includes('mode=edit') ? 'edit' : 'view' };
      }
      throw new Error(`unexpected ${path}`);
    });

    const view = renderPage(<FileViewerPage />, 'tab-doc');

    await waitFor(() => {
      expect(screen.getByRole('button', { name: ui.files.edit })).toBeTruthy();
    });
    expect(mockSetPortalTabTitle).toHaveBeenCalledWith('tab-doc', 'Смета.xlsx');
    expect(isTabDirty('tab-doc')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: ui.files.edit }));
    await waitFor(() => {
      expect(screen.getByTestId('file-viewer-body').getAttribute('data-mode')).toBe('edit');
    });
    expect(isTabDirty('tab-doc')).toBe(true);

    // Скрытие вкладки в <Activity mode="hidden"> НЕ сбрасывает dirty.
    mockIsTabHiddenInActivity.mockReturnValue(true);
    view.unmount();
    expect(isTabDirty('tab-doc')).toBe(true);
  });

  it('показывает состояние «Файл недоступен» и переход на главную при 403/404', async () => {
    mockApi.mockImplementation(async (path: string) => {
      if (path === '/files/office-config') return OFFICE_CONFIG;
      throw new Error('403 Forbidden');
    });

    renderPage(<FileViewerPage />);

    await waitFor(() => {
      expect(screen.getByText(ui.files.documentUnavailableTitle)).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: ui.files.documentOpenHome }));
    expect(mockNavigate).toHaveBeenCalledWith({ to: '/home' });
  });
});
