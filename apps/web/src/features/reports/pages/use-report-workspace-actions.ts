import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';
import {
  Permission,
  ui,
  type CreateReportBody,
  type DashboardScopeContext,
  type ReportFolder,
  type ReportSection,
  type ReportSummary,
  type SaveDashboardBody,
} from '@nodus/contracts';

import { useProjectGroups, useProjectsList } from '../../../shared/api/projects-list.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { openDashboardEntityCard, useSignedMediaUrls } from '../../../shared/dashboard/index.js';
import type { PreviewOption } from '../components/report-header.js';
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

const SECTION_PATH: Record<'shared' | 'personal' | 'templates', string> = {
  shared: '/reports/shared',
  personal: '/reports/my',
  templates: '/reports/templates',
};

export type NameDialogState =
  | { kind: 'create_folder'; parentId: string | null }
  | { kind: 'rename_folder'; folder: ReportFolder }
  | { kind: 'rename_report'; report: ReportSummary }
  | null;

/** Хук состояния, запросов и мутаций рабочего пространства раздела «Отчёты». */
export function useReportWorkspaceActions(
  section: 'shared' | 'personal' | 'templates',
  selectedReportId: string | undefined,
) {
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
  const [nameDialog, setNameDialog] = useState<NameDialogState>(null);
  const [previewProjectId, setPreviewProjectId] = useState<string>('');
  const [previewPortfolioId, setPreviewPortfolioId] = useState('all');
  const navigateToReport = (targetSection: 'shared' | 'personal' | 'templates', id?: string) => {
    const base = SECTION_PATH[targetSection];
    void navigate({ to: (id ? `${base}/${id}` : base) as never });
  };
  useEffect(() => {
    if (!selectedReportId && visibleReports[0]) navigateToReport(section, visibleReports[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- редирект только при смене вкладки/появлении первого отчёта
  }, [section, selectedReportId, visibleReports[0]?.id]);

  const report = detailQuery.data;
  const projectsQuery = useProjectsList({ enabled: report?.scopeKind === 'project' });
  const groupsQuery = useProjectGroups({ enabled: report?.scopeKind === 'portfolio' });
  const previewProjects = useMemo<readonly PreviewOption[]>(
    () => (projectsQuery.data?.items ?? []).map((p) => ({ id: p.id, name: p.name })),
    [projectsQuery.data?.items],
  );
  const previewPortfolios = useMemo<readonly PreviewOption[]>(
    () => [
      { id: 'all', name: ui.reports.header.selectPortfolioPlaceholder },
      ...(Array.isArray(groupsQuery.data) ? groupsQuery.data : []).map((g) => ({
        id: g.id,
        name: g.name,
      })),
    ],
    [groupsQuery.data],
  );

  const effectivePreviewProjectId =
    previewProjectId && previewProjects.some((p) => p.id === previewProjectId)
      ? previewProjectId
      : (previewProjects[0]?.id ?? '');

  const scopeContext = useMemo<DashboardScopeContext>(() => {
    if (!report) return { kind: 'company' };
    if (report.scopeKind === 'project') {
      const pid = report.projectId ?? (effectivePreviewProjectId || undefined);
      return pid ? { kind: 'project', projectId: pid } : { kind: 'company' };
    }
    if (report.scopeKind === 'portfolio') {
      const pid =
        report.portfolioId ?? (previewPortfolioId === 'all' ? undefined : previewPortfolioId);
      return { kind: 'portfolio', ...(pid ? { portfolioId: pid } : {}) };
    }
    return { kind: 'company' };
  }, [effectivePreviewProjectId, previewPortfolioId, report]);

  const rawUploadMedia = useMemo(
    () => (report?.canEdit ? (file: File) => uploadReportMedia(report.id, file) : undefined),
    [report?.canEdit, report?.id],
  );
  const media = useSignedMediaUrls(report?.mediaUrls, rawUploadMedia);

  const runtime = useMemo(
    () => ({
      queryPrefix: `report:${report?.id ?? 'none'}`,
      queryWidget: (body: Parameters<typeof queryReportWidget>[1], signal?: AbortSignal) =>
        queryReportWidget(report!.id, body, signal),
      drilldownWidget: (body: Parameters<typeof drilldownReportWidget>[1], signal?: AbortSignal) =>
        drilldownReportWidget(report!.id, body, signal),
      uploadMedia: media.uploadMedia,
      resolveFileUrl: media.resolveFileUrl,
      onOpenEntityCard: openDashboardEntityCard,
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
    [
      builderSchemaQuery.data,
      media.resolveFileUrl,
      media.uploadMedia,
      report,
      scopeContext,
      sourcesQuery.data,
    ],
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
        targetSec === 'personal'
          ? ui.reports.tree.copiedToMyToast
          : ui.reports.labels.copySuccessToast,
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

  const openCreateModal = (folderId: string | null = null, templateId: string | null = null) => {
    setCreateSectionOverride(templateId ? 'personal' : null);
    setCreateFolderId(folderId);
    setCreateTemplateId(templateId);
    setCreateOpen(true);
  };

  return {
    canCreateReport,
    canCreateFolder,
    treeQuery,
    templatesQuery,
    detailQuery,
    effectiveReportId,
    report,
    freshCreatedId,
    runtime,
    previewProjects,
    previewPortfolios,
    previewProjectId: effectivePreviewProjectId,
    setPreviewProjectId,
    previewPortfolioId,
    setPreviewPortfolioId,
    navigateToReport,
    saveDocument: (body: SaveDashboardBody) => saveDocMut.mutateAsync(body),
    toggleFavorite: (id: string, isFavorite: boolean) =>
      void favoriteMut.mutateAsync({ id, isFavorite }),
    moveReportToFolder: (id: string, folderId: string | null) =>
      void updateReportMut.mutateAsync({ id, body: { folderId } }),
    handleDuplicate,
    openCreateModal,
    dialogs: {
      createOpen,
      setCreateOpen,
      createSection: createSectionOverride ?? section,
      createFolderId,
      createTemplateId,
      createPending: createReportMut.isPending,
      onCreateSubmit: (body: CreateReportBody) => void handleCreateReport(body),
      shareTarget,
      setShareTarget,
      deleteReportTarget,
      setDeleteReportTarget,
      deleteReportPending: deleteReportMut.isPending,
      onDeleteReportConfirm: (rep: ReportSummary) => void handleDeleteReport(rep),
      deleteFolderTarget,
      setDeleteFolderTarget,
      deleteFolderPending: deleteFolderMut.isPending,
      onDeleteFolderConfirm: (folder: ReportFolder) => void handleDeleteFolder(folder),
      nameDialog,
      setNameDialog,
      namePending:
        createFolderMut.isPending || updateFolderMut.isPending || updateReportMut.isPending,
      onNameSubmit: (name: string) => void handleNameSubmit(name),
    },
  };
}
