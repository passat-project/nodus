// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Permission,
  SYSTEM_REPORT_TEMPLATES,
  ui,
  type ReportDetail,
  type ReportTreeResponse,
} from '@nodus/contracts';

import { reportKeys } from '../../../shared/api/reports-keys.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { useUpdateReportShares } from '../api/reports-queries.js';
import { ReportsWorkspacePage } from './reports-workspace-page.js';

const mockApi = vi.fn();
const mockNavigate = vi.fn();
const compactWidth = vi.hoisted(() => ({ below: false }));

vi.mock('../../../shared/lib/use-element-width.js', () => ({
  useElementWidthBelow: () => ({ ref: { current: null }, below: compactWidth.below }),
}));

vi.mock('../../../shared/api-client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../shared/api-client.js')>();
  return {
    ...actual,
    api: (...args: unknown[]) => mockApi(...args),
  };
});

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mockNavigate,
  useRouterState: (opts?: { select?: (s: { location: { pathname: string } }) => unknown }) => {
    const state = { location: { pathname: '/reports/shared' } };
    return opts?.select ? opts.select(state) : state;
  },
}));

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver = ResizeObserverStub;

const REPORT_ID = '00000000-0000-4000-8000-00000000rp01';
const FOLDER_ID = '00000000-0000-4000-8000-00000000rf01';

function setupReportsApi(canEdit: boolean) {
  const tpl = SYSTEM_REPORT_TEMPLATES[2]!;
  const summary = {
    id: REPORT_ID,
    section: 'shared' as const,
    scopeKind: 'company' as const,
    projectId: null,
    portfolioId: null,
    folderId: FOLDER_ID,
    ownerId: 'u-admin',
    title: tpl.title,
    description: tpl.description,
    icon: tpl.icon,
    isSystem: true,
    isFavorite: false,
    sharedWithMe: false,
    canEdit,
    canShare: canEdit,
    canDelete: canEdit,
    updatedAt: '2026-12-12T10:00:00.000Z',
  };
  const tree: ReportTreeResponse = {
    section: 'shared',
    folders: [
      {
        id: FOLDER_ID,
        section: 'shared',
        parentId: null,
        name: 'Руководство',
        sortOrder: 0,
        canManage: canEdit,
      },
    ],
    reports: [summary],
    favorites: [],
    sharedWithMe: [],
    canCreateFolder: canEdit,
    canCreateReport: canEdit,
  };
  const detail: ReportDetail = {
    ...summary,
    revision: 1,
    document: tpl.document(),
  };

  mockApi.mockImplementation(async (path: string) => {
    if (path.startsWith('/reports/tree')) return tree;
    if (path === `/reports/${REPORT_ID}`) return detail;
    if (path.startsWith('/reports?')) return { items: [summary] };
    if (path === '/reports/builder/schema') return { entities: [], registries: [] };
    if (path === '/home/sources') return { enabledSources: [], metrics: [], openChannels: [] };
    if (path.endsWith('/widgets/query')) {
      return { status: 'empty', generatedAt: '2026-12-12T10:00:00.000Z', data: null };
    }
    return {};
  });
}

afterEach(() => {
  cleanup();
  mockApi.mockReset();
  mockNavigate.mockReset();
  compactWidth.below = false;
  useAuthStore.setState({ user: null });
});

/** Интеграционные тесты сплит-экрана раздела «Отчёты» (#1466): дерево папок и RBAC двух ролей. */
describe('ReportsWorkspacePage (#1466)', () => {
  it('обычный сотрудник видит папку и общий отчёт, но не видит кнопку «Настроить» и «Поделиться»', async () => {
    useAuthStore.setState({
      user: { id: 'u-emp', displayName: 'Сотрудник', email: 'e@nodus.by', permissions: [] },
    });
    setupReportsApi(false);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <ReportsWorkspacePage section="shared" selectedReportId={REPORT_ID} />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Руководство')).toBeTruthy();
      expect(screen.getByRole('heading', { name: SYSTEM_REPORT_TEMPLATES[2]!.title })).toBeTruthy();
    });
    expect(screen.queryByRole('button', { name: ui.home.dashboard.editButton })).toBeNull();
    expect(screen.queryByRole('button', { name: ui.reports.tree.share })).toBeNull();
  });

  it('менеджер отчётов с reports.manage_shared видит кнопки «Настроить» и «Поделиться»', async () => {
    useAuthStore.setState({
      user: {
        id: 'u-admin',
        displayName: 'Администратор',
        email: 'a@nodus.by',
        permissions: [Permission.REPORTS_MANAGE_SHARED],
      },
    });
    setupReportsApi(true);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <ReportsWorkspacePage section="shared" selectedReportId={REPORT_ID} />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: ui.home.dashboard.editButton })).toBeTruthy();
      expect(screen.getByRole('button', { name: ui.reports.tree.share })).toBeTruthy();
    });
  });

  it('личный нерасшаренный отчёт с рамкой personal показывает бейдж «Только вы» и пилюлю «Только мои данные» (#1843)', async () => {
    const personalTpl = SYSTEM_REPORT_TEMPLATES[0]!;
    const personalSummary = {
      id: REPORT_ID,
      section: 'personal' as const,
      scopeKind: 'personal' as const,
      projectId: null,
      portfolioId: null,
      folderId: null,
      ownerId: 'u-emp',
      title: personalTpl.title,
      description: personalTpl.description,
      icon: personalTpl.icon,
      isSystem: false,
      isFavorite: false,
      sharedWithMe: false,
      canEdit: true,
      canShare: true,
      canDelete: true,
      sharesCount: 0,
      updatedAt: '2026-12-24T10:00:00.000Z',
    };
    const tree: ReportTreeResponse = {
      section: 'personal',
      folders: [],
      reports: [personalSummary],
      favorites: [],
      sharedWithMe: [],
      canCreateFolder: true,
      canCreateReport: true,
    };
    let currentSharesCount = 0;
    const makeDetail = (): ReportDetail => ({
      ...personalSummary,
      sharesCount: currentSharesCount,
      revision: 1,
      document: personalTpl.document(),
    });
    mockApi.mockImplementation(async (path: string) => {
      if (path.startsWith('/reports/tree')) return tree;
      if (path === `/reports/${REPORT_ID}/shares`) {
        currentSharesCount = 1;
        return {
          reportId: REPORT_ID,
          rules: [{ subjectKind: 'user', subjectId: 'u-colleague', level: 'view' }],
        };
      }
      if (path === `/reports/${REPORT_ID}`) return makeDetail();
      if (path.startsWith('/reports?')) return { items: [personalSummary] };
      if (path.startsWith('/workflows/types')) return [];
      if (path.startsWith('/projects')) return { items: [] };
      if (path === '/reports/builder/schema') return { entities: [], registries: [] };
      if (path === '/home/sources') return { enabledSources: [], metrics: [], openChannels: [] };
      if (path.endsWith('/widgets/query')) {
        return { status: 'empty', generatedAt: '2026-12-24T10:00:00.000Z', data: null };
      }
      return {};
    });

    useAuthStore.setState({
      user: { id: 'u-emp', displayName: 'Сотрудник', email: 'e@nodus.by', permissions: [] },
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <ReportsWorkspacePage section="personal" selectedReportId={REPORT_ID} />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText(ui.reports.header.onlyYouBadge)).toBeTruthy();
      expect(screen.getByText(ui.reports.header.personalScopeBadge)).toBeTruthy();
    });

    // Сохранение правила шаринга синхронно обновляет sharesCount в кэше детали и снимает бейдж «Только вы» без F5.
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: qc }, children);
    const { result } = renderHook(() => useUpdateReportShares(), { wrapper });
    await result.current.mutateAsync({
      id: REPORT_ID,
      body: { rules: [{ subjectKind: 'user', subjectId: 'u-colleague', level: 'view' }] },
    });
    expect(qc.getQueryData<ReportDetail>(reportKeys.detail(REPORT_ID))?.sharesCount).toBe(1);
    await waitFor(() => {
      expect(screen.queryByText(ui.reports.header.onlyYouBadge)).toBeNull();
    });
  });

  it('узкая рабочая зона: дерево уходит в шторку «Папки и отчёты», раздел доступен в компактной панели (#1869)', async () => {
    compactWidth.below = true;
    useAuthStore.setState({
      user: {
        id: 'u-admin',
        displayName: 'Администратор',
        email: 'a@nodus.by',
        permissions: [Permission.REPORTS_MANAGE_SHARED],
      },
    });
    setupReportsApi(true);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <ReportsWorkspacePage section="shared" selectedReportId={REPORT_ID} />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: SYSTEM_REPORT_TEMPLATES[2]!.title })).toBeTruthy();
    });
    // В компактном режиме сплит-дерева нет: оно открывается кнопкой-шторкой.
    expect(screen.queryByText('Руководство')).toBeNull();
    expect(
      screen.getByRole('button', {
        name: `${ui.reports.title}: ${ui.reports.tabs.shared}`,
      }),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: ui.reports.tree.treeSection }));
    await waitFor(() => {
      expect(screen.getByText('Руководство')).toBeTruthy();
      expect(screen.getByRole('button', { name: ui.reports.tabs.templates })).toBeTruthy();
    });
  });
});
