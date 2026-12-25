// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SYSTEM_REPORT_TEMPLATES, ui, type ReportDetail } from '@nodus/contracts';

import { useAuthStore } from '../../../shared/auth-store.js';
import type { ReportTreePaneProps } from '../components/report-tree-pane.js';
import type { useReportWorkspaceActions } from './use-report-workspace-actions.js';

type WorkspaceActions = ReturnType<typeof useReportWorkspaceActions>;

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  below: true,
  ws: null as unknown as WorkspaceActions,
}));

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mocks.navigate,
  useRouterState: (opts?: { select?: (s: { location: { pathname: string } }) => unknown }) => {
    const state = { location: { pathname: '/reports/shared' } };
    return opts?.select ? opts.select(state) : state;
  },
}));

vi.mock('../../../shared/lib/use-element-width.js', () => ({
  useElementWidthBelow: () => ({ ref: { current: null }, below: mocks.below }),
}));

vi.mock('./use-report-workspace-actions.js', () => ({
  useReportWorkspaceActions: () => mocks.ws,
}));

vi.mock('../components/report-tree-pane.js', () => ({
  ReportTreePane: (props: ReportTreePaneProps) => {
    const actions: [string, () => void][] = [
      ['tree-retry', () => props.onRetry?.()],
      ['tree-select', () => props.onSelectReport('r2')],
      ['tree-create-report', () => props.onCreateReport('f1')],
      ['tree-create-folder', () => props.onCreateFolder('f1')],
      ['tree-rename-folder', () => props.onRenameFolder({ id: 'f1', name: 'F' } as never)],
      ['tree-delete-folder', () => props.onDeleteFolder({ id: 'f1', name: 'F' } as never)],
      ['tree-rename-report', () => props.onRenameReport({ id: 'r1', title: 'R' } as never)],
      ['tree-duplicate', () => props.onDuplicateReport({ id: 'r1', title: 'R' } as never)],
      [
        'tree-share',
        () => props.onShareReport({ id: 'r1', title: 'R', section: 'shared' } as never),
      ],
      ['tree-delete-report', () => props.onDeleteReport({ id: 'r1', title: 'R' } as never)],
      ['tree-favorite', () => props.onToggleFavorite({ id: 'r1', isFavorite: false } as never)],
      ['tree-move-report', () => props.onMoveReportToFolder?.({ id: 'r1' } as never, 'f2')],
      ['tree-move-folder', () => props.onMoveFolderToParent?.({ id: 'f1' } as never, null)],
    ];
    return (
      <div data-testid="tree-pane" data-embedded={String(Boolean(props.embedded))}>
        {actions.map(([label, run]) => (
          <button key={label} type="button" onClick={run}>
            {label}
          </button>
        ))}
      </div>
    );
  },
}));

vi.mock('./report-workspace-dialogs.js', () => ({
  ReportWorkspaceDialogs: () => null,
}));

import { ReportsWorkspacePage } from './reports-workspace-page.js';

const tpl = SYSTEM_REPORT_TEMPLATES[2]!;
const report: ReportDetail = {
  id: 'r1',
  section: 'shared',
  scopeKind: 'company',
  projectId: null,
  portfolioId: null,
  folderId: null,
  ownerId: 'u-admin',
  title: tpl.title,
  description: tpl.description,
  icon: tpl.icon,
  isSystem: true,
  isFavorite: false,
  sharedWithMe: false,
  canEdit: true,
  canShare: true,
  canDelete: true,
  updatedAt: '2026-12-25T10:00:00.000Z',
  revision: 1,
  document: tpl.document(),
};

function makeWs() {
  const dialogs = {
    createOpen: false,
    setCreateOpen: vi.fn(),
    createSection: 'shared',
    createFolderId: null,
    createTemplateId: null,
    createPending: false,
    onCreateSubmit: vi.fn(),
    shareTarget: null,
    setShareTarget: vi.fn(),
    deleteReportTarget: null,
    setDeleteReportTarget: vi.fn(),
    deleteReportPending: false,
    onDeleteReportConfirm: vi.fn(),
    deleteFolderTarget: null,
    setDeleteFolderTarget: vi.fn(),
    deleteFolderPending: false,
    onDeleteFolderConfirm: vi.fn(),
    nameDialog: null,
    setNameDialog: vi.fn(),
    namePending: false,
    onNameSubmit: vi.fn(),
  };
  return {
    dialogs,
    treeQuery: {
      data: {
        section: 'shared',
        folders: [],
        reports: [],
        favorites: [],
        sharedWithMe: [],
        canCreateFolder: true,
        canCreateReport: true,
      },
      isPending: false,
      isError: false,
      isPlaceholderData: false,
      refetch: vi.fn(),
    },
    detailQuery: { isPending: false, isError: false, refetch: vi.fn() },
    templatesQuery: { data: { items: [] } },
    report,
    effectiveReportId: report.id,
    canCreateReport: true,
    canCreateFolder: true,
    navigateToReport: vi.fn(),
    prefetchReport: vi.fn(),
    openCreateModal: vi.fn(),
    handleDuplicate: vi.fn(),
    toggleFavorite: vi.fn(),
    moveReportToFolder: vi.fn(),
    moveFolderToParent: vi.fn(),
    createFolders: [],
    runtime: {},
    copyPending: false,
    exportPending: false,
    needsProjectPicker: false,
    needsPortfolioPicker: false,
    previewProjects: [],
    previewPortfolios: [],
    previewProjectId: '',
    previewPortfolioId: 'all',
    setPreviewProjectId: vi.fn(),
    setPreviewPortfolioId: vi.fn(),
    freshCreatedId: null,
    saveDocument: vi.fn(),
  };
}

async function openTree() {
  fireEvent.click(screen.getByRole('button', { name: ui.reports.tree.treeSection }));
  await waitFor(() => expect(screen.getByTestId('tree-pane')).toBeTruthy());
}

async function ensureTree() {
  if (!screen.queryByTestId('tree-pane')) await openTree();
}

beforeEach(() => {
  mocks.navigate.mockReset();
  mocks.below = true;
  mocks.ws = makeWs() as unknown as WorkspaceActions;
  useAuthStore.setState({
    user: {
      id: 'u-admin',
      displayName: 'Администратор',
      email: 'a@nodus.by',
      permissions: ['reports.manage_shared' as never],
    },
  });
});

afterEach(() => {
  cleanup();
});

describe('ReportsWorkspacePage — компактный режим (#1869)', () => {
  it('шторка дерева вызывает все действия и переводит вкладки раздела', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <ReportsWorkspacePage section="shared" selectedReportId={report.id} />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: report.title })).toBeTruthy();
    });

    // Действия дерева в шторке: каждое закрывает шторку и делегирует в ws/dialogs.
    const actions: [string, () => void][] = [
      ['tree-retry', () => expect(mocks.ws.treeQuery.refetch).toHaveBeenCalledTimes(1)],
      ['tree-select', () => expect(mocks.ws.navigateToReport).toHaveBeenCalledWith('shared', 'r2')],
      [
        'tree-create-report',
        () => expect(mocks.ws.openCreateModal).toHaveBeenCalledWith('f1', null),
      ],
      [
        'tree-create-folder',
        () =>
          expect(mocks.ws.dialogs.setNameDialog).toHaveBeenCalledWith({
            kind: 'create_folder',
            parentId: 'f1',
          }),
      ],
      [
        'tree-rename-folder',
        () =>
          expect(mocks.ws.dialogs.setNameDialog).toHaveBeenCalledWith({
            kind: 'rename_folder',
            folder: { id: 'f1', name: 'F' },
          }),
      ],
      [
        'tree-delete-folder',
        () =>
          expect(mocks.ws.dialogs.setDeleteFolderTarget).toHaveBeenCalledWith({
            id: 'f1',
            name: 'F',
          }),
      ],
      [
        'tree-rename-report',
        () =>
          expect(mocks.ws.dialogs.setNameDialog).toHaveBeenCalledWith({
            kind: 'rename_report',
            report: { id: 'r1', title: 'R' },
          }),
      ],
      [
        'tree-duplicate',
        () => expect(mocks.ws.handleDuplicate).toHaveBeenCalledWith({ id: 'r1', title: 'R' }),
      ],
      [
        'tree-share',
        () =>
          expect(mocks.ws.dialogs.setShareTarget).toHaveBeenCalledWith({
            id: 'r1',
            title: 'R',
            section: 'shared',
          }),
      ],
      [
        'tree-delete-report',
        () =>
          expect(mocks.ws.dialogs.setDeleteReportTarget).toHaveBeenCalledWith({
            id: 'r1',
            title: 'R',
          }),
      ],
      ['tree-favorite', () => expect(mocks.ws.toggleFavorite).toHaveBeenCalledWith('r1', true)],
      [
        'tree-move-report',
        () => expect(mocks.ws.moveReportToFolder).toHaveBeenCalledWith('r1', 'f2'),
      ],
      [
        'tree-move-folder',
        () => expect(mocks.ws.moveFolderToParent).toHaveBeenCalledWith('f1', null),
      ],
    ];
    for (const [label, assert] of actions) {
      await ensureTree();
      fireEvent.click(screen.getByText(label));
      assert();
    }
    await ensureTree();
    expect(screen.getByTestId('tree-pane').dataset.embedded).toBe('true');

    // Вкладки раздела из шторки: «Шаблоны» → navigateToReport, «Права доступа» → /reports/access.
    await ensureTree();
    fireEvent.click(screen.getByRole('button', { name: ui.reports.tabs.templates }));
    expect(mocks.ws.navigateToReport).toHaveBeenCalledWith('templates');

    await ensureTree();
    fireEvent.click(screen.getByRole('button', { name: ui.reports.tabs.access }));
    expect(mocks.navigate).toHaveBeenCalledWith({ to: '/reports/access' });

    // Активная вкладка просто закрывает шторку без перехода.
    vi.mocked(mocks.ws.navigateToReport).mockClear();
    await ensureTree();
    fireEvent.click(screen.getByRole('button', { name: ui.reports.tabs.shared }));
    expect(mocks.ws.navigateToReport).not.toHaveBeenCalled();
  });

  it('на широкой рабочей зоне дерево остаётся в сплите, компактной панели нет', async () => {
    mocks.below = false;
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <ReportsWorkspacePage section="shared" selectedReportId={report.id} />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId('tree-pane')).toBeTruthy();
    });
    expect(screen.queryByRole('button', { name: ui.reports.tree.treeSection })).toBeNull();
    expect(screen.getByTestId('tree-pane').dataset.embedded).toBe('false');
  });
});
