import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { toast } from 'sonner';
import {
  Permission,
  ui,
  type CreateReportBody,
  type ReportFolder,
  type ReportSection,
  type ReportSummary,
  type SaveDashboardBody,
} from '@nodus/contracts';

import { useAuthStore } from '../../../shared/auth-store.js';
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
import { prefetchReportDetail } from '../api/reports-prefetch.js';
import {
  buildDuplicateReportBody,
  collectReportTreeItems,
  REPORT_SECTION_PATH,
} from './report-copy-title.js';
import { useReportCanvasRuntime, useReportPreviewScope } from './use-report-preview-scope.js';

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
  const queryClient = useQueryClient();
  const currentPathname = useRouterState({ select: (s) => s.location.pathname });
  const permissions = useAuthStore((s) => s.user?.permissions);
  const canManageShared =
    (permissions?.includes(Permission.REPORTS_MANAGE_SHARED) ?? false) ||
    (permissions?.includes(Permission.REPORTS_MANAGE_ALL) ?? false);
  const canCreateReport = section === 'personal' ? true : canManageShared;
  const canCreateFolder = section === 'personal' ? true : canManageShared;

  const [createOpen, setCreateOpen] = useState(false);
  const [createFolderId, setCreateFolderId] = useState<string | null>(null);
  const [createTemplateId, setCreateTemplateId] = useState<string | null>(null);
  const [createSectionOverride, setCreateSectionOverride] = useState<ReportSection | null>(null);
  const [freshCreatedId, setFreshCreatedId] = useState<string | null>(null);
  const [shareTarget, setShareTarget] = useState<{
    id: string;
    title: string;
    section: ReportSection;
  } | null>(null);
  const [deleteReportTarget, setDeleteReportTarget] = useState<ReportSummary | null>(null);
  const [deleteFolderTarget, setDeleteFolderTarget] = useState<ReportFolder | null>(null);
  const [nameDialog, setNameDialog] = useState<NameDialogState>(null);
  /** Синхронная защита от повторной отправки мутаций создания/копирования/переименования до ответа сервера. */
  const submitInFlightRef = useRef({ create: false, duplicate: false, name: false });

  const createSection = createSectionOverride ?? section;
  const treeQuery = useReportTree(section);
  const extraTreeQuery = useReportTree(
    createSection,
    createOpen && createSection !== section && createSection !== 'project',
  );
  const templatesQuery = useReportsList({ section: 'templates' }, createOpen);

  const allTreeReports = useMemo(() => collectReportTreeItems(treeQuery.data), [treeQuery.data]);
  const effectiveReportId =
    selectedReportId ?? (!treeQuery.isPlaceholderData ? allTreeReports[0]?.id : undefined);

  const detailQuery = useReportDetail(effectiveReportId);
  const report = detailQuery.data;
  const sourcesQuery = useReportSources(Boolean(report?.canEdit));
  const builderSchemaQuery = useBuilderSchema(Boolean(report?.canEdit));

  const prefetchReport = useCallback(
    (id: string) => {
      void prefetchReportDetail(queryClient, id);
    },
    [queryClient],
  );

  const createReportMut = useCreateReport();
  const updateReportMut = useUpdateReportMeta();
  const saveDocMut = useSaveReportDocument();
  const deleteReportMut = useDeleteReport();
  const createFolderMut = useCreateReportFolder();
  const updateFolderMut = useUpdateReportFolder();
  const deleteFolderMut = useDeleteReportFolder();
  const favoriteMut = useToggleReportFavorite();

  const firstReportId = allTreeReports[0]?.id;
  const navigateToReport = useCallback(
    (targetSection: 'shared' | 'personal' | 'templates', id?: string, replace = false) => {
      const base = REPORT_SECTION_PATH[targetSection];
      void navigate({ to: (id ? `${base}/${id}` : base) as never, replace });
    },
    [navigate],
  );
  useEffect(() => {
    // Авторедирект срабатывает ТОЛЬКО на точном корне текущей вкладки и на свежих данных секции —
    // исключает перехват ухода пользователя на другой раздел портала (урок #1466).
    const onSectionRoot = currentPathname === REPORT_SECTION_PATH[section];
    if (onSectionRoot && !selectedReportId && !treeQuery.isPlaceholderData && firstReportId) {
      navigateToReport(section, firstReportId, true);
    }
  }, [
    currentPathname,
    firstReportId,
    navigateToReport,
    section,
    selectedReportId,
    treeQuery.isPlaceholderData,
  ]);

  const {
    needsProjectPicker,
    needsPortfolioPicker,
    previewProjects,
    previewPortfolios,
    previewProjectId: effectivePreviewProjectId,
    setPreviewProjectId,
    previewPortfolioId,
    setPreviewPortfolioId,
    previewLoading,
    previewError,
    retryPreviewScope,
    waitingForProjectScope,
    scopeContext,
  } = useReportPreviewScope(report);

  const { runtime, exportPending } = useReportCanvasRuntime({
    report,
    scopeContext,
    waitingForProjectScope,
    sources: sourcesQuery.data,
    builderSchema: builderSchemaQuery.data,
  });

  const handleCreateReport = async (body: CreateReportBody) => {
    if (submitInFlightRef.current.create) return;
    submitInFlightRef.current.create = true;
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
      toast.error(ui.reports.labels.actionErrorToast);
    } finally {
      submitInFlightRef.current.create = false;
    }
  };

  const handleDuplicate = async (target: ReportSummary, forceSection?: 'personal') => {
    if (submitInFlightRef.current.duplicate) return;
    submitInFlightRef.current.duplicate = true;
    try {
      const targetSec = forceSection ?? (canCreateReport ? section : 'personal');
      const created = await createReportMut.mutateAsync(
        buildDuplicateReportBody(target, targetSec),
      );
      toast.success(
        targetSec === 'personal'
          ? ui.reports.tree.copiedToMyToast
          : ui.reports.labels.copySuccessToast,
      );
      navigateToReport(targetSec, created.id);
    } catch {
      toast.error(ui.reports.labels.actionErrorToast);
    } finally {
      submitInFlightRef.current.duplicate = false;
    }
  };

  const handleDeleteReport = async (target: ReportSummary) => {
    try {
      await deleteReportMut.mutateAsync(target.id);
      setDeleteReportTarget(null);
      if (effectiveReportId === target.id) {
        const next = allTreeReports.find((r) => r.id !== target.id);
        navigateToReport(section, next?.id, true);
      }
    } catch {
      toast.error(ui.reports.labels.actionErrorToast);
    }
  };

  const handleDeleteFolder = async (folder: ReportFolder) => {
    try {
      await deleteFolderMut.mutateAsync(folder.id);
      setDeleteFolderTarget(null);
    } catch {
      toast.error(ui.reports.labels.actionErrorToast);
    }
  };

  const handleNameSubmit = async (name: string) => {
    if (!nameDialog || submitInFlightRef.current.name) return;
    submitInFlightRef.current.name = true;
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
      toast.error(ui.reports.labels.actionErrorToast);
    } finally {
      submitInFlightRef.current.name = false;
    }
  };

  const openCreateModal = (folderId: string | null = null, templateId: string | null = null) => {
    setCreateSectionOverride(templateId ? 'personal' : null);
    setCreateFolderId(folderId);
    setCreateTemplateId(templateId);
    setCreateOpen(true);
  };

  const createFolders =
    createSection === section
      ? (treeQuery.data?.folders ?? [])
      : (extraTreeQuery.data?.folders ?? []);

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
    copyPending: createReportMut.isPending,
    exportPending,
    needsProjectPicker,
    needsPortfolioPicker,
    previewProjects,
    previewPortfolios,
    previewProjectId: effectivePreviewProjectId,
    setPreviewProjectId,
    previewPortfolioId,
    setPreviewPortfolioId,
    previewLoading,
    previewError,
    retryPreviewScope,
    createFolders,
    prefetchReport,
    navigateToReport,
    saveDocument: (id: string, body: SaveDashboardBody) => saveDocMut.mutateAsync({ id, body }),
    toggleFavorite: async (id: string, isFavorite: boolean) => {
      try {
        await favoriteMut.mutateAsync({ id, isFavorite });
      } catch {
        toast.error(ui.reports.labels.actionErrorToast);
      }
    },
    moveReportToFolder: async (id: string, folderId: string | null) => {
      try {
        await updateReportMut.mutateAsync({ id, body: { folderId } });
      } catch {
        toast.error(ui.reports.labels.actionErrorToast);
      }
    },
    moveFolderToParent: async (id: string, parentId: string | null) => {
      try {
        await updateFolderMut.mutateAsync({ id, body: { parentId } });
      } catch {
        toast.error(ui.reports.labels.actionErrorToast);
      }
    },
    handleDuplicate,
    openCreateModal,
    dialogs: {
      createOpen,
      setCreateOpen,
      createSection,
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
