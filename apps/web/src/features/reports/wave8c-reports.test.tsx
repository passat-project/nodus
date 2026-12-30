// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { ui, type ReportSummary, type ReportTreeResponse } from '@nodus/contracts';

const { reportsApiMock, useReportSharesMock, useReportUsageMock } = vi.hoisted(() => ({
  reportsApiMock: { deleteReport: vi.fn() },
  useReportSharesMock: vi.fn(),
  useReportUsageMock: vi.fn(),
}));

vi.mock('./api/reports-api.js', async (orig) => {
  const actual = await orig<typeof import('./api/reports-api.js')>();
  return { ...actual, deleteReport: reportsApiMock.deleteReport };
});
vi.mock('../../shared/api/departments-list.js', () => ({ useDepartmentsList: () => [] }));
vi.mock('../../shared/api/roles.js', () => ({ useRoles: () => ({ data: [] }) }));
vi.mock('../../shared/api/users-list.js', () => ({
  useActiveUsersList: () => ({ data: { items: [{ id: 'u-1', displayName: 'Иванов И.И.' }] } }),
}));
vi.mock('./api/reports-queries.js', async (orig) => {
  const actual = await orig<typeof import('./api/reports-queries.js')>();
  return {
    ...actual,
    useReportShares: (...args: unknown[]) => useReportSharesMock(...args),
    useReportUsage: (...args: unknown[]) => useReportUsageMock(...args),
  };
});

import { reportKeys } from '../../shared/api/reports-keys.js';
import { useAuthStore } from '../../shared/auth-store.js';
import {
  loadDashboardDraft,
  saveDashboardDraft,
} from '../../shared/dashboard/model/dashboard-editor-draft.js';
import { useDeleteReport } from './api/reports-queries.js';
import { ReportCreateDialog } from './components/report-create-dialog.js';
import { DeleteReportDialog } from './components/report-delete-dialog.js';
import { ReportNameDialog } from './components/report-folder-dialog.js';
import { ReportShareDialog } from './components/report-share-dialog.js';
import { ReportTreePane } from './components/report-tree-pane.js';
import { buildCopyReportTitle } from './pages/report-copy-title.js';

/** Создаёт сводку отчёта для тестов дерева и диалогов. */
function makeSummary(overrides: Partial<ReportSummary> = {}): ReportSummary {
  return {
    id: 'rep-1',
    title: 'Отчёт продаж',
    description: null,
    section: 'personal',
    scopeKind: 'company',
    icon: 'chart',
    folderId: null,
    isSystem: false,
    isFavorite: false,
    sharedWithMe: false,
    canEdit: true,
    canShare: true,
    canDelete: true,
    updatedAt: '2026-12-20T00:00:00.000Z',
    ...overrides,
  } as ReportSummary;
}

/** Проверки кэша, копирования, ошибок, дублирования сабмита и прав в «Отчётах» (W12-12..W12-17). */
describe('reports module hardening (W12-12..W12-17)', () => {
  afterEach(() => {
    cleanup();
    sessionStorage.clear();
    useAuthStore.setState({ user: null });
    vi.clearAllMocks();
  });

  it('W12-12: useDeleteReport синхронно вырезает отчёт из trees/lists и удаляет черновик', async () => {
    reportsApiMock.deleteReport.mockResolvedValueOnce(undefined);
    const qc = new QueryClient();
    const rep = makeSummary({ id: 'rep-x' });
    const tree: ReportTreeResponse = {
      section: 'personal',
      canCreateFolder: true,
      canCreateReport: true,
      folders: [],
      reports: [rep],
      sharedWithMe: [rep],
      favorites: [rep],
    };
    qc.setQueryData(reportKeys.tree('personal'), tree);
    qc.setQueryData(reportKeys.list({ section: 'personal' }), { items: [rep] });
    saveDashboardDraft(
      'rep-x',
      {
        draft: {
          schemaVersion: 2,
          defaults: { period: '30d' },
          layoutSettings: { widthMode: 'standard' },
          globalFilters: [],
          pages: [{ id: 'p-1', title: 'Основная', widgets: [] }],
        },
        past: [],
        future: [],
      },
      1,
    );

    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useDeleteReport(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync('rep-x');
    });

    const updatedTree = qc.getQueryData<ReportTreeResponse>(reportKeys.tree('personal'));
    expect(updatedTree?.reports).toEqual([]);
    expect(updatedTree?.sharedWithMe).toEqual([]);
    expect(updatedTree?.favorites).toEqual([]);
    expect(
      qc.getQueryData<{ items: ReportSummary[] }>(reportKeys.list({ section: 'personal' }))?.items,
    ).toEqual([]);
    expect(loadDashboardDraft('rep-x')).toBeNull();
  });

  it('W12-13: buildCopyReportTitle укладывает длинное название в лимит 120 символов', () => {
    const longTitle = 'А'.repeat(120);
    const copy = buildCopyReportTitle(longTitle, ui.reports.labels.copySuffix);
    expect(copy.length).toBeLessThanOrEqual(120);
    expect(copy.endsWith(` ${ui.reports.labels.copySuffix}`)).toBe(true);
  });

  it('W12-14 & W12-17: ReportShareDialog показывает ошибку с повтором и скрывает «Вся компания» для personal', () => {
    useAuthStore.setState({ user: { id: 'u-1', permissions: [] } as never });
    const refetch = vi.fn();
    useReportSharesMock.mockReturnValue({
      data: undefined,
      isPending: false,
      isError: true,
      refetch,
    });
    const qc = new QueryClient();

    render(
      <QueryClientProvider client={qc}>
        <ReportShareDialog
          reportId="rep-1"
          reportTitle="Личный отчёт"
          reportSection="personal"
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );

    expect(screen.getByText(ui.reports.dialogs.shareLoadError)).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: ui.reports.dialogs.shareAddRule }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(screen.queryByText(ui.reports.dialogs.shareSubjectAll)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: ui.home.dashboard.retry }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('W12-14: DeleteReportDialog блокирует удаление шаблона пока грузится usage и даёт повтор при ошибке', () => {
    const tpl = makeSummary({ id: 'tpl-1', section: 'templates', title: 'Шаблон' });
    const refetch = vi.fn();
    useReportUsageMock.mockReturnValue({
      data: undefined,
      isPending: true,
      isError: false,
      refetch,
    });

    const { rerender } = render(
      <DeleteReportDialog report={tpl} pending={false} onClose={vi.fn()} onConfirm={vi.fn()} />,
    );
    expect(
      (screen.getByRole('button', { name: ui.reports.tree.delete }) as HTMLButtonElement).disabled,
    ).toBe(true);

    useReportUsageMock.mockReturnValue({
      data: undefined,
      isPending: false,
      isError: true,
      refetch,
    });
    rerender(
      <DeleteReportDialog report={tpl} pending={false} onClose={vi.fn()} onConfirm={vi.fn()} />,
    );
    expect(screen.getByText(ui.reports.dialogs.deleteUsageLoadError)).toBeTruthy();
    // При ошибке загрузки привязок шаблона удаление остаётся заблокированным (fail-closed, #2040).
    expect(
      (screen.getByRole('button', { name: ui.reports.tree.delete }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: ui.home.dashboard.retry }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('W12-14: ReportTreePane при isError показывает ошибку и кнопку «Повторить» вместо пустого состояния', () => {
    const onRetry = vi.fn();
    render(
      <ReportTreePane
        section="shared"
        tree={undefined}
        loading={false}
        isError
        onRetry={onRetry}
        selectedReportId={undefined}
        canCreateReport={false}
        canCreateFolder={false}
        onSelectReport={vi.fn()}
        onToggleFavorite={vi.fn()}
        onDuplicateReport={vi.fn()}
        onRenameReport={vi.fn()}
        onShareReport={vi.fn()}
        onMoveReportToFolder={vi.fn()}
        onDeleteReport={vi.fn()}
        onCreateReport={vi.fn()}
        onCreateFolder={vi.fn()}
        onRenameFolder={vi.fn()}
        onDeleteFolder={vi.fn()}
      />,
    );
    expect(screen.getByText(ui.reports.tree.loadError)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.home.dashboard.retry }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('W12-16: ReportCreateDialog и ReportNameDialog блокируют повторный submit при pending=true', () => {
    const onCreate = vi.fn();
    const first = render(
      <ReportCreateDialog
        open
        section="personal"
        folders={[]}
        templates={[]}
        pending
        onOpenChange={vi.fn()}
        onSubmit={onCreate}
      />,
    );
    const titleInput = document.body.querySelector('input[maxlength="120"]') as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: 'Новый' } });
    fireEvent.submit(titleInput.form!);
    expect(onCreate).not.toHaveBeenCalled();
    first.unmount();

    const onRename = vi.fn();
    render(
      <ReportNameDialog
        open
        title="Папка"
        label="Название"
        initialName="Сметы"
        pending
        onOpenChange={vi.fn()}
        onSubmit={onRename}
      />,
    );
    const nameInput = document.body.querySelector('input[maxlength="80"]') as HTMLInputElement;
    fireEvent.submit(nameInput.form!);
    expect(onRename).not.toHaveBeenCalled();
  });
});
