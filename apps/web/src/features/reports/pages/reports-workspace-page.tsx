import { useEffect, useState } from 'react';
import { BarChart3, Building2, ChevronDown, Folder, Plus, User } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';

import { DashboardCanvas } from '../../../shared/dashboard/index.js';
import { ReportHeader } from '../components/report-header.js';
import { ReportTreePane } from '../components/report-tree-pane.js';
import { ReportWorkspaceDialogs } from './report-workspace-dialogs.js';
import { useReportWorkspaceActions } from './use-report-workspace-actions.js';

interface ReportsWorkspacePageProps {
  section: 'shared' | 'personal' | 'templates';
  selectedReportId: string | undefined;
}

/**
 * Основное сплит-окно раздела «Отчёты» (`/reports/shared`, `/reports/my`, `/reports/templates`, #1466):
 * слева ресайзабельное дерево папок и отчётов, справа шапка `h-14` и полотно `DashboardCanvas`.
 */
export function ReportsWorkspacePage({ section, selectedReportId }: ReportsWorkspacePageProps) {
  const ws = useReportWorkspaceActions(section, selectedReportId);
  const { report, dialogs } = ws;

  // Скелетон только на холодном старте при задержке > 280 мс (без вспышки на быстрых переходах, nodus-ui-style).
  const isColdLoading = Boolean(ws.effectiveReportId) && !report && ws.detailQuery.isPending;
  const [showColdSkeleton, setShowColdSkeleton] = useState(false);
  useEffect(() => {
    if (!isColdLoading) {
      setShowColdSkeleton(false);
      return;
    }
    const timer = setTimeout(() => setShowColdSkeleton(true), 280);
    return () => clearTimeout(timer);
  }, [isColdLoading]);

  return (
    <div className="flex h-full min-h-0 w-full flex-1 overflow-hidden">
      <ReportTreePane
        section={section}
        tree={ws.treeQuery.data}
        loading={ws.treeQuery.isPending && !ws.treeQuery.data}
        isError={ws.treeQuery.isError}
        onRetry={() => void ws.treeQuery.refetch()}
        selectedReportId={ws.effectiveReportId}
        canCreateReport={ws.canCreateReport}
        canCreateFolder={ws.canCreateFolder}
        onSelectReport={(id) => ws.navigateToReport(section, id)}
        onPrefetchReport={ws.prefetchReport}
        onCreateReport={(folderId) => ws.openCreateModal(folderId ?? null, null)}
        onCreateFolder={(parentId) =>
          dialogs.setNameDialog({ kind: 'create_folder', parentId: parentId ?? null })
        }
        onRenameFolder={(folder) => dialogs.setNameDialog({ kind: 'rename_folder', folder })}
        onDeleteFolder={(folder) => dialogs.setDeleteFolderTarget(folder)}
        onRenameReport={(rep) => dialogs.setNameDialog({ kind: 'rename_report', report: rep })}
        onDuplicateReport={(rep) => void ws.handleDuplicate(rep)}
        onShareReport={(rep) =>
          dialogs.setShareTarget({ id: rep.id, title: rep.title, section: rep.section })
        }
        onDeleteReport={(rep) => dialogs.setDeleteReportTarget(rep)}
        onToggleFavorite={(rep) => void ws.toggleFavorite(rep.id, !rep.isFavorite)}
        onMoveReportToFolder={(rep, folderId) => void ws.moveReportToFolder(rep.id, folderId)}
        onMoveFolderToParent={(folder, parentId) => void ws.moveFolderToParent(folder.id, parentId)}
      />

      <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-card">
        {!ws.effectiveReportId && ws.treeQuery.isError && !ws.treeQuery.data ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
            <p className="text-sm text-muted-foreground">{ui.reports.tree.loadError}</p>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void ws.treeQuery.refetch()}
            >
              {ui.home.dashboard.retry}
            </Button>
          </div>
        ) : !ws.effectiveReportId && !ws.treeQuery.isPending && !ws.treeQuery.isPlaceholderData ? (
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
            {ws.canCreateReport ? (
              <Button type="button" size="sm" onClick={() => ws.openCreateModal(null, null)}>
                <Plus className="mr-1.5 size-4" />
                {ui.reports.tree.createReport}
              </Button>
            ) : null}
          </div>
        ) : !report &&
          (ws.detailQuery.isPending || ws.treeQuery.isPending || ws.treeQuery.isPlaceholderData) ? (
          showColdSkeleton ? (
            <div className="flex-1 space-y-4 p-6">
              <div className="h-10 w-64 animate-pulse rounded-lg bg-muted" />
              <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="node-panel h-28 animate-pulse bg-muted/50" />
                ))}
              </div>
            </div>
          ) : (
            <div className="flex-1" />
          )
        ) : ws.detailQuery.isError || !report ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
            <p className="text-sm text-muted-foreground">{ui.reports.labels.notFoundOrDenied}</p>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void ws.detailQuery.refetch()}
            >
              {ui.home.dashboard.retry}
            </Button>
          </div>
        ) : (
          <DashboardCanvas
            key={report.id}
            resetKey={report.id}
            document={report.document}
            revision={report.revision}
            canEdit={report.canEdit}
            autoEnterEdit={ws.freshCreatedId === report.id}
            runtime={ws.runtime}
            onSaveDocument={(body) => ws.saveDocument(report.id, body)}
            onReloadDocument={() => void ws.detailQuery.refetch()}
            onCopyToMyReports={
              report.section !== 'personal'
                ? () => void ws.handleDuplicate(report, 'personal')
                : undefined
            }
            copyPending={ws.copyPending}
            exportPending={ws.exportPending}
            renderHeader={(actions) => (
              <ReportHeader
                report={report}
                isEditing={actions.isEditing}
                canUndo={actions.canUndo}
                canRedo={actions.canRedo}
                saving={actions.saving}
                copyPending={ws.copyPending}
                exportPending={ws.exportPending}
                widthMode={actions.widthMode}
                showWidthToggle={actions.showWidthToggle}
                onWidthModeChange={actions.onWidthModeChange}
                onEnterEdit={actions.canEdit ? actions.onEnterEdit : undefined}
                onAddWidget={actions.onAddWidget}
                onUndo={actions.onUndo}
                onRedo={actions.onRedo}
                onCancelEdit={actions.onCancel}
                onSaveEdit={actions.onSave}
                onToggleFavorite={() => void ws.toggleFavorite(report.id, !report.isFavorite)}
                onShare={() =>
                  dialogs.setShareTarget({
                    id: report.id,
                    title: report.title,
                    section: report.section,
                  })
                }
                onDuplicate={() => void ws.handleDuplicate(report)}
                onCopyToMyReports={
                  report.section !== 'personal'
                    ? () => void ws.handleDuplicate(report, 'personal')
                    : undefined
                }
                onExportExcel={actions.onExportExcel}
                onPrint={actions.onPrint}
                onUseTemplate={
                  report.section === 'templates'
                    ? () => ws.openCreateModal(null, report.id)
                    : undefined
                }
                onRename={() => dialogs.setNameDialog({ kind: 'rename_report', report })}
                onDelete={() => dialogs.setDeleteReportTarget(report)}
              />
            )}
            toolbarLeftSlot={
              report.scopeKind === 'personal' ? (
                <span
                  title={ui.reports.header.personalScopeTooltip}
                  className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border/80 bg-muted/40 px-2.5 text-xs font-medium text-foreground"
                >
                  <User className="size-3 shrink-0 text-muted-foreground" />
                  <span className="optical-center whitespace-nowrap">
                    {ui.reports.header.personalScopeBadge}
                  </span>
                </span>
              ) : report.scopeKind === 'project' || report.scopeKind === 'portfolio' ? (
                (report.scopeKind === 'project' && !ws.needsProjectPicker) ||
                (report.scopeKind === 'portfolio' && !ws.needsPortfolioPicker) ? (
                  <span className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border/80 bg-muted/40 px-2.5 text-xs font-medium text-foreground">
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
                        ? ws.previewProjects
                        : ws.previewPortfolios
                      ).find(
                        (opt) =>
                          opt.id ===
                          (report.scopeKind === 'project' ? report.projectId : report.portfolioId),
                      )?.name ?? ui.reports.projectTab.ownReportBadge}
                    </span>
                  </span>
                ) : (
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
                            ? ws.previewProjects
                            : ws.previewPortfolios
                          ).find(
                            (opt) =>
                              opt.id ===
                              (report.scopeKind === 'project'
                                ? ws.previewProjectId
                                : ws.previewPortfolioId),
                          )?.name ?? ui.reports.header.selectProjectPlaceholder}
                        </span>
                        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="w-72">
                      <DropdownMenuRadioGroup
                        value={
                          report.scopeKind === 'project'
                            ? ws.previewProjectId
                            : ws.previewPortfolioId
                        }
                        onValueChange={
                          report.scopeKind === 'project'
                            ? ws.setPreviewProjectId
                            : ws.setPreviewPortfolioId
                        }
                      >
                        {(report.scopeKind === 'project'
                          ? ws.previewProjects
                          : ws.previewPortfolios
                        ).map((opt) => (
                          <DropdownMenuRadioItem key={opt.id} value={opt.id}>
                            {opt.name}
                          </DropdownMenuRadioItem>
                        ))}
                      </DropdownMenuRadioGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )
              ) : undefined
            }
          />
        )}
      </main>

      <ReportWorkspaceDialogs
        folders={ws.createFolders}
        templates={ws.templatesQuery.data?.items ?? []}
        {...dialogs}
      />
    </div>
  );
}
