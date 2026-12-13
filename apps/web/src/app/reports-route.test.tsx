// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultHomeDashboardDocument } from '@nodus/contracts';

const routerMocks = vi.hoisted(() => ({
  pathname: '/reports/shared/rep-1',
  navigate: vi.fn(),
}));

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>();
  return {
    ...actual,
    useNavigate: () => routerMocks.navigate,
    useRouterState: (opts?: { select?: (s: { location: { pathname: string } }) => unknown }) => {
      const state = { location: { pathname: routerMocks.pathname } };
      return opts?.select ? opts.select(state) : state;
    },
  };
});

vi.mock('../features/reports/api/reports-api.js', () => ({
  fetchReportTree: vi.fn().mockResolvedValue({
    section: 'shared',
    folders: [],
    reports: [
      {
        id: 'rep-1',
        section: 'shared',
        scopeKind: 'company',
        projectId: null,
        portfolioId: null,
        folderId: null,
        ownerId: 'u-1',
        title: 'Сводка по компании',
        description: '',
        icon: 'chart',
        isSystem: false,
        systemCode: null,
        isFavorite: false,
        sharedWithMe: false,
        canEdit: true,
        canShare: true,
        canDelete: true,
        updatedAt: new Date().toISOString(),
      },
    ],
    sharedWithMe: [],
    favorites: [],
    canCreateReport: true,
    canCreateFolder: true,
  }),
  fetchReportDetail: vi.fn().mockResolvedValue({
    id: 'rep-1',
    section: 'shared',
    scopeKind: 'company',
    projectId: null,
    portfolioId: null,
    folderId: null,
    ownerId: 'u-1',
    title: 'Сводка по компании',
    description: '',
    icon: 'chart',
    isSystem: false,
    systemCode: null,
    isFavorite: false,
    sharedWithMe: false,
    canEdit: true,
    canShare: true,
    canDelete: true,
    updatedAt: new Date().toISOString(),
    revision: 1,
    document: defaultHomeDashboardDocument(),
    mediaUrls: {},
  }),
  fetchReportsList: vi.fn().mockResolvedValue({ items: [], total: 0 }),
  fetchReportSources: vi.fn().mockResolvedValue({ sources: [], channels: [] }),
  fetchBuilderSchema: vi.fn().mockResolvedValue({ entities: [], registries: [] }),
  fetchReportShares: vi.fn().mockResolvedValue({ rules: [] }),
  fetchReportUsage: vi.fn().mockResolvedValue({ projectTypes: [] }),
  createReport: vi.fn(),
  updateReportMeta: vi.fn(),
  saveReportDocument: vi.fn(),
  deleteReport: vi.fn(),
  createReportFolder: vi.fn(),
  updateReportFolder: vi.fn(),
  deleteReportFolder: vi.fn(),
  updateReportShares: vi.fn(),
  toggleReportFavorite: vi.fn(),
  queryReportWidget: vi.fn().mockResolvedValue({ status: 'empty', generatedAt: '', data: null }),
  drilldownReportWidget: vi.fn().mockResolvedValue({ title: '', items: [], total: 0 }),
  uploadReportMedia: vi.fn(),
  exportReportXlsx: vi.fn(),
}));

import { useAuthStore } from '../shared/auth-store.js';
import { ReportsRoute } from './reports-route.js';

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver = ResizeObserverStub;

describe('ReportsRoute: защита от перехвата ухода в другой модуль (#1466)', () => {
  beforeEach(() => {
    routerMocks.navigate.mockReset();
    routerMocks.pathname = '/reports/shared/rep-1';
    useAuthStore.setState({
      status: 'authenticated',
      user: {
        id: 'u-1',
        email: 'admin@nodus.local',
        displayName: 'Админ',
        permissions: ['reports.manage_all'],
        modules: ['reports'],
      } as never,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('НЕ перехватывает переход на /projects или /automation, когда pathname уже ушёл из /reports', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <ReportsRoute />
      </QueryClientProvider>,
    );

    // Дожидаемся загрузки дерева и документа отчёта.
    expect(await screen.findByRole('heading', { name: 'Сводка по компании' })).toBeTruthy();

    // Симулируем переход TanStack Router на чужой раздел до размонтирования ReportsRoute.
    routerMocks.pathname = '/projects';
    rerender(
      <QueryClientProvider client={qc}>
        <ReportsRoute />
      </QueryClientProvider>,
    );
    expect(routerMocks.navigate).not.toHaveBeenCalled();

    routerMocks.pathname = '/automation';
    rerender(
      <QueryClientProvider client={qc}>
        <ReportsRoute />
      </QueryClientProvider>,
    );
    expect(routerMocks.navigate).not.toHaveBeenCalled();

    // На точном корне /reports/shared автовыбор первого отчёта по-прежнему работает с replace: true.
    routerMocks.pathname = '/reports/shared';
    rerender(
      <QueryClientProvider client={qc}>
        <ReportsRoute />
      </QueryClientProvider>,
    );
    expect(routerMocks.navigate).toHaveBeenCalledWith({
      to: '/reports/shared/rep-1',
      replace: true,
    });
  });
});
