import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { BarChart3, Building2, ChevronDown, Folder, Plus } from 'lucide-react';
import { toast } from 'sonner';
import {
  Permission,
  ui,
  type CreateReportBody,
  type DashboardScopeContext,
  type ReportFolder,
  type ReportSection,
  type ReportSummary,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';

import { useAuthStore } from '../../../shared/auth-store.js';
import { DashboardCanvas } from '../../../shared/dashboard/index.js';
import {
  drilldownReportWidget,
  exportReportXlsx,
  queryReportWidget,
  uploadReportMedia,
} from '../api/reports-api.js';
import {
  useBuilderSchema,
  useCreateReport,
  useCreateReportFolder,
  useDeleteReport,
  useDeleteReportFolder,
  useReportDetail,
  useReportSources,
  useReportTree,
  useReportsList,
  useSaveReportDocument,
  useToggleReportFavorite,
  useUpdateReportFolder,
  useUpdateReportMeta,
} from '../api/reports-queries.js';
import { ReportCreateDialog } from '../components/report-create-dialog.js';
import { DeleteFolderDialog, DeleteReportDialog } from '../components/report-delete-dialog.js';
import { ReportNameDialog } from '../components/report-folder-dialog.js';
import { ReportHeader, type PreviewOption } from '../components/report-header.js';
import { ReportTreePane } from '../components/report-tree-pane.js';
import { ReportShareDialog } from '../components/report-share-dialog.js';

const SECTION_PATH: Record<'shared' | 'personal' | 'templates', string> = {
  shared: '/reports/shared',
  personal: '/reports/my',
  templates: '/reports/templates',
};

const DEMO_PREVIEW_PROJECTS: readonly PreviewOption[] = [
  { id: '00000000-0000-4000-8000-000000000101', name: 'ЖК «Северный берег», корпус 4' },
  { id: '00000000-0000-4000-8000-000000000102', name: 'Бизнес-центр на пр. Победителей' },
  { id: '00000000-0000-4000-8000-000000000103', name: 'Школа на 1020 мест, мкр. Лошица' },
];

const DEMO_PREVIEW_PORTFOLIOS: readonly PreviewOption[] = [
  { id: 'all', name: ui.reports.header.selectPortfolioPlaceholder },
  { id: '00000000-0000-4000-8000-000000000201', name: 'Жилое строительство' },
  { id: '00000000-0000-4000-8000-000000000202', name: 'Общественные здания' },
  { id: '00000000-0000-4000-8000-000000000203', name: 'Промышленные объекты' },
];

interface ReportsWorkspacePageProps {
  section: 'shared' | 'personal' | 'templates';
  selectedReportId: string | undefined;
}

/**
 * Основное сплит-окно раздела «Отчёты» (`/reports/shared`, `/reports/my`, `/reports/templates`, #1466):
 * слева ресайзабельное дерево папок и отчётов, справа шапка `h-14` и полотно `DashboardCanvas`.
 */
export function ReportsWorkspacePage({ section, selectedReportId }: ReportsWorkspacePageProps) {
  const navigate = useNavigate();
  const permissions = useAuthStore((s) => s.user?.permissions);
  const canManageShared =
    (permissions?.includes(Permission.REPORTS_MANAGE_SHARED) ?? false) ||
    (permissions?.includes(Permission.REPORTS_MANAGE_ALL) ?? false);
  const canCreateReport = section === 'personal' ? true : canManageShared;
  const canCreateFolder = section === 'personal' ? true : canManageShared;

  const treeQuery = useReportTree(section);
  const templatesQuery = useReportsList({ section: 'templates' }, true);
  const sourcesQuery = useReportSources(true);
  const builderSchemaQuery = useBuilderSchema(true);

  const visibleReports = treeQuery.data?.reports ?? [];
  const effectiveReportId = selectedReportId ?? visibleReports[0]?.id;

  const detailQuery = useReportDetail(effectiveReportId);
  const createReportMut = useCreateReport();
  const updateReportMut = useUpdateReportMeta();
  const saveDocMut = useSaveReportDocument(effectiveReportId ?? '');
  const deleteReportMut = useDeleteReport();
  const createFolderMut = useCreateReportFolder();
  const updateFolderMut = useUpdateReportFolder();
  const deleteFolderMut = useDeleteReportFolder();
  const favoriteMut = useToggleReportFavorite();

  // Состояния модальных окон и предпросмотра контекста шаблона (C12).
  const [createOpen, setCreateOpen] = useState(false);
  const [createFolderId, setCreateFolderId] = useState<string | null>(null);
  const [createTemplateId, setCreateTemplateId] = useState<string | null>(null);
  const [createSectionOverride, setCreateSectionOverride] = useState<ReportSection | null>(null);
  const [freshCreatedId, setFreshCreatedId] = useState<string | null>(null);
  const [shareTarget, setShareTarget] = useState<{ id: string; title: string } | null>(null);
  const [deleteReportTarget, setDeleteReportTarget] = useState<ReportSummary | null>(null);
  const [deleteFolderTarget, setDeleteFolderTarget] = useState<ReportFolder | null>(null);
  const [nameDialog, setNameDialog] = useState<
    | { kind: 'create_folder'; parentId: string | null }
    | { kind: 'rename_folder'; folder: ReportFolder }
    | { kind: 'rename_report'; report: ReportSummary }
    | null
  >(null);
  const [previewProjectId, setPreviewProjectId] = useState<string>(DEMO_PREVIEW_PROJECTS[0]!.id);
  const [previewPortfolioId, setPreviewPortfolioId] = useState<string>('all');

  const navigateToReport = (targetSection: 'shared' | 'personal' | 'templates', id?: string) => {
    const base = SECTION_PATH[targetSection];
    void navigate({ to: (id ? `${base}/${id}` : base) as never });
  };

  // Автовыбор первого видимого отчёта, если открыт корень вкладки без ID.
  useEffect(() => {
    if (!selectedReportId && visibleReports[0]) {
      navigateToReport(section, visibleReports[0].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- редирект только при смене вкладки/появлении первого отчёта
  }, [section, selectedReportId, visibleReports[0]?.id]);

  const report = detailQuery.data;

  const scopeContext = useMemo<DashboardScopeContext>(() => {
    if (!report) return { kind: 'company' };
    if (report.scopeKind === 'project') {
      return { kind: 'project', projectId: report.projectId ?? previewProjectId };
    }
    if (report.scopeKind === 'portfolio') {
      const pid =
        report.portfolioId ?? (previewPortfolioId === 'all' ? undefined : previewPortfolioId);
      return { kind: 'portfolio', ...(pid ? { portfolioId: pid } : {}) };
    }
    return { kind: 'company' };
  }, [previewPortfolioId, previewProjectId, report]);

  const runtime = useMemo(
    () => ({
      queryPrefix: `report:${report?.id ?? 'none'}`,
      queryWidget: (body: Parameters<typeof queryReportWidget>[1], signal?: AbortSignal) =>
        queryReportWidget(report!.id, body, signal),
      drilldownWidget: (body: Parameters<typeof drilldownReportWidget>[1], signal?: AbortSignal) =>
        drilldownReportWidget(report!.id, body, signal),
      uploadMedia: report?.canEdit ? (file: File) => uploadReportMedia(report.id, file) : undefined,
      exportXlsx: report
        ? async (widgetId?: string) => {
            try {
              toast.message(ui.reports.header.exportingToast);
              await exportReportXlsx(report.id, report.title, {
                ...(widgetId ? { widgetId } : {}),
                scopeContext,
              });
              toast.success(ui.reports.header.exportedToast);
            } catch {
              toast.error(ui.reports.header.exportError);
            }
          }
        : undefined,
      sources: sourcesQuery.data,
      builderSchema: builderSchemaQuery.data,
      scopeContext,
      allowCompanyWidgets: report?.scopeKind !== 'project',
    }),
    [builderSchemaQuery.data, report, scopeContext, sourcesQuery.data],
  );

  const handleCreateReport = async (body: CreateReportBody) => {
    try {
      const created = await createReportMut.mutateAsync(body);
      setCreateOpen(false);
      setCreateSectionOverride(null);
      if (!body.sourceReportId) setFreshCreatedId(created.id);
      const targetSec =
        created.section === 'personal' || created.section === 'templates'
          ? created.section
          : 'shared';
      navigateToReport(targetSec, created.id);
    } catch {
      toast.error(ui.home.dashboard.saveError);
    }
  };

  const handleDuplicate = async (target: ReportSummary) => {
    try {
      const targetSec = canCreateReport ? section : 'personal';
      const created = await createReportMut.mutateAsync({
        title: `${target.title} (копия)`,
        description: target.description ?? undefined,
        section: targetSec,
        scopeKind: target.scopeKind,
        icon: target.icon,
        folderId: targetSec === section ? target.folderId : null,
        sourceReportId: target.id,
        visibleToAll: targetSec === 'shared',
      });
      toast.success(
        targetSec === 'personal' ? ui.reports.tree.copiedToMyToast : 'Копия отчёта создана',
      );
      navigateToReport(targetSec, created.id);
    } catch {
      toast.error(ui.home.dashboard.saveError);
    }
  };

  const handleDeleteReport = async (target: ReportSummary) => {
    try {
      await deleteReportMut.mutateAsync(target.id);
      setDeleteReportTarget(null);
      if (effectiveReportId === target.id) {
        const next = visibleReports.find((r) => r.id !== target.id);
        navigateToReport(section, next?.id);
      }
    } catch {
      toast.error(ui.home.dashboard.saveError);
    }
  };

  const handleDeleteFolder = async (folder: ReportFolder) => {
    try {
      await deleteFolderMut.mutateAsync(folder.id);
      setDeleteFolderTarget(null);
    } catch {
      toast.error(ui.home.dashboard.saveError);
    }
  };

  const handleNameSubmit = async (name: string) => {
    if (!nameDialog) return;
    try {
      if (nameDialog.kind === 'create_folder') {
        await createFolderMut.mutateAsync({ section, parentId: nameDialog.parentId, name });
      } else if (nameDialog.kind === 'rename_folder') {
        await updateFolderMut.mutateAsync({ id: nameDialog.folder.id, body: { name } });
      } else {
        await updateReportMut.mutateAsync({ id: nameDialog.report.id, body: { title: name } });
      }
      setNameDialog(null);
    } catch {
      toast.error(ui.home.dashboard.saveError);
    }
  };

  return (
    <div className="flex h-full min-h-0 w-full flex-1 overflow-hidden">
      <ReportTreePane
        section={section}
        tree={treeQuery.data}
        loading={treeQuery.isPending}
        selectedReportId={effectiveReportId}
        canCreateReport={canCreateReport}
        canCreateFolder={canCreateFolder}
        onSelectReport={(id) => navigateToReport(section, id)}
        onCreateReport={(folderId) => {
          setCreateSectionOverride(null);
          setCreateFolderId(folderId ?? null);
          setCreateTemplateId(null);
          setCreateOpen(true);
        }}
        onCreateFolder={(parentId) =>
          setNameDialog({ kind: 'create_folder', parentId: parentId ?? null })
        }
        onRenameFolder={(folder) => setNameDialog({ kind: 'rename_folder', folder })}
        onDeleteFolder={(folder) => setDeleteFolderTarget(folder)}
        onRenameReport={(rep) => setNameDialog({ kind: 'rename_report', report: rep })}
        onDuplicateReport={(rep) => void handleDuplicate(rep)}
        onShareReport={(rep) => setShareTarget({ id: rep.id, title: rep.title })}
        onDeleteReport={(rep) => setDeleteReportTarget(rep)}
        onToggleFavorite={(rep) =>
          void favoriteMut.mutateAsync({ id: rep.id, isFavorite: !rep.isFavorite })
        }
        onMoveReportToFolder={(rep, folderId) =>
          void updateReportMut.mutateAsync({ id: rep.id, body: { folderId } })
        }
      />

      <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-background">
        {!effectiveReportId ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
            <span className="flex size-12 items-center justify-center rounded-xl border border-border bg-card text-primary">
              <BarChart3 className="size-6" />
            </span>
            <h2 className="text-base font-semibold text-foreground">
              {section === 'shared'
                ? ui.reports.tree.emptyShared
                : section === 'personal'
                  ? ui.reports.tree.emptyPersonal
                  : ui.reports.tree.emptyTemplates}
            </h2>
            <p className="max-w-md text-sm text-muted-foreground">{ui.reports.tree.emptyHint}</p>
            {canCreateReport ? (
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  setCreateSectionOverride(null);
                  setCreateFolderId(null);
                  setCreateTemplateId(null);
                  setCreateOpen(true);
                }}
              >
                <Plus className="mr-1.5 size-4" />
                {ui.reports.tree.createReport}
              </Button>
            ) : null}
          </div>
        ) : detailQuery.isPending ? (
          <div className="flex-1 space-y-4 p-6">
            <div className="h-10 w-64 animate-pulse rounded-lg bg-muted" />
            <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="node-panel h-28 animate-pulse bg-muted/50" />
              ))}
            </div>
          </div>
        ) : detailQuery.isError || !report ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
            <p className="text-sm text-muted-foreground">{ui.reports.labels.notFoundOrDenied}</p>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void detailQuery.refetch()}
            >
              {ui.home.dashboard.retry}
            </Button>
          </div>
        ) : (
          <DashboardCanvas
            resetKey={report.id}
            document={report.document}
            revision={report.revision}
            canEdit={report.canEdit}
            autoEnterEdit={freshCreatedId === report.id}
            runtime={runtime}
            onSaveDocument={(body) => saveDocMut.mutateAsync(body)}
            onReloadDocument={() => void detailQuery.refetch()}
            onCopyToMyReports={
              report.section !== 'personal' ? () => void handleDuplicate(report) : undefined
            }
            renderHeader={(actions) => (
              <ReportHeader
                report={report}
                isEditing={actions.isEditing}
                canUndo={actions.canUndo}
                canRedo={actions.canRedo}
                saving={actions.saving}
                widthMode={actions.widthMode}
                showWidthToggle={actions.showWidthToggle}
                onWidthModeChange={actions.onWidthModeChange}
                onEnterEdit={actions.canEdit ? actions.onEnterEdit : undefined}
                onAddWidget={actions.onAddWidget}
                onUndo={actions.onUndo}
                onRedo={actions.onRedo}
                onCancelEdit={actions.onCancel}
                onSaveEdit={actions.onSave}
                onToggleFavorite={() =>
                  void favoriteMut.mutateAsync({ id: report.id, isFavorite: !report.isFavorite })
                }
                onShare={() => setShareTarget({ id: report.id, title: report.title })}
                onDuplicate={() => void handleDuplicate(report)}
                onCopyToMyReports={
                  report.section !== 'personal' ? () => void handleDuplicate(report) : undefined
                }
                onExportExcel={actions.onExportExcel}
                onPrint={actions.onPrint}
                onUseTemplate={
                  report.section === 'templates'
                    ? () => {
                        setCreateSectionOverride('personal');
                        setCreateFolderId(null);
                        setCreateTemplateId(report.id);
                        setCreateOpen(true);
                      }
                    : undefined
                }
                onRename={() => setNameDialog({ kind: 'rename_report', report })}
                onDelete={() => setDeleteReportTarget(report)}
              />
            )}
            toolbarLeftSlot={
              report.scopeKind === 'project' || report.scopeKind === 'portfolio' ? (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border/80 bg-card px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {report.scopeKind === 'project' ? (
                        <Folder className="size-3.5 shrink-0 text-muted-foreground" />
                      ) : (
                        <Building2 className="size-3.5 shrink-0 text-muted-foreground" />
                      )}
                      <span className="text-muted-foreground">
                        {report.scopeKind === 'project'
                          ? `${ui.reports.filters.projectPrefix}:`
                          : `${ui.reports.filters.portfolioPrefix}:`}
                      </span>
                      <span className="max-w-[260px] truncate leading-normal">
                        {(report.scopeKind === 'project'
                          ? DEMO_PREVIEW_PROJECTS
                          : DEMO_PREVIEW_PORTFOLIOS
                        ).find(
                          (opt) =>
                            opt.id ===
                            (report.scopeKind === 'project'
                              ? previewProjectId
                              : previewPortfolioId),
                        )?.name ?? ''}
                      </span>
                      <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="w-72">
                    <DropdownMenuRadioGroup
                      value={report.scopeKind === 'project' ? previewProjectId : previewPortfolioId}
                      onValueChange={
                        report.scopeKind === 'project' ? setPreviewProjectId : setPreviewPortfolioId
                      }
                    >
                      {(report.scopeKind === 'project'
                        ? DEMO_PREVIEW_PROJECTS
                        : DEMO_PREVIEW_PORTFOLIOS
                      ).map((opt) => (
                        <DropdownMenuRadioItem key={opt.id} value={opt.id}>
                          {opt.name}
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : undefined
            }
          />
        )}
      </main>

      <ReportCreateDialog
        open={createOpen}
        section={createSectionOverride ?? section}
        folders={treeQuery.data?.folders ?? []}
        templates={templatesQuery.data?.items ?? []}
        initialFolderId={createFolderId}
        initialTemplateId={createTemplateId}
        pending={createReportMut.isPending}
        onOpenChange={setCreateOpen}
        onSubmit={(body) => void handleCreateReport(body)}
      />

      <ReportShareDialog
        reportId={shareTarget?.id ?? null}
        reportTitle={shareTarget?.title ?? ''}
        onClose={() => setShareTarget(null)}
      />

      <DeleteReportDialog
        report={deleteReportTarget}
        pending={deleteReportMut.isPending}
        onClose={() => setDeleteReportTarget(null)}
        onConfirm={(rep) => void handleDeleteReport(rep)}
      />

      <DeleteFolderDialog
        folder={deleteFolderTarget}
        pending={deleteFolderMut.isPending}
        onClose={() => setDeleteFolderTarget(null)}
        onConfirm={(folder) => void handleDeleteFolder(folder)}
      />

      <ReportNameDialog
        open={nameDialog !== null}
        title={
          nameDialog?.kind === 'create_folder'
            ? ui.reports.dialogs.folderCreateTitle
            : nameDialog?.kind === 'rename_folder'
              ? ui.reports.dialogs.folderRenameTitle
              : ui.reports.tree.rename
        }
        label={
          nameDialog?.kind === 'rename_report'
            ? ui.reports.dialogs.fieldTitle
            : ui.reports.dialogs.folderNameLabel
        }
        initialName={
          nameDialog?.kind === 'rename_folder'
            ? nameDialog.folder.name
            : nameDialog?.kind === 'rename_report'
              ? nameDialog.report.title
              : ''
        }
        pending={
          createFolderMut.isPending || updateFolderMut.isPending || updateReportMut.isPending
        }
        onOpenChange={(v) => !v && setNameDialog(null)}
        onSubmit={(name) => void handleNameSubmit(name)}
      />
    </div>
  );
}
