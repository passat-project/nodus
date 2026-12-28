import { useCallback, useMemo, useState } from 'react';
import {
  ui,
  type BiBuilderSchemaResponse,
  type DashboardScopeContext,
  type DashboardSourcesResponse,
  type ExportReportBody,
  type ReportDetail,
} from '@nodus/contracts';

import { useProjectGroups, useProjectsList } from '../../../shared/api/projects-list.js';
import { openDashboardEntityCard, useSignedMediaUrls } from '../../../shared/dashboard/index.js';
import { useSessionXlsxExport } from '../../../shared/lib/use-session-xlsx-export.js';
import {
  drilldownReportWidget,
  exportReportXlsx,
  queryReportWidget,
  uploadReportMedia,
} from '../api/reports-api.js';
import type { PreviewOption } from '../components/report-header.js';

/**
 * Управляет контекстом предпросмотра проекта / портфеля для отчётов и шаблонов (#1466):
 * для закреплённого `report.projectId`/`report.portfolioId` пикер скрывается;
 * пока справочник проектов ещё грузится — выставляет `waitingForProjectScope: true` (без отката на `company`, I8).
 */
export function useReportPreviewScope(report: ReportDetail | undefined) {
  const [previewProjectId, setPreviewProjectId] = useState<string>('');
  const [previewPortfolioId, setPreviewPortfolioId] = useState('all');

  const needsProjectPicker = report?.scopeKind === 'project' && !report.projectId;
  const needsPortfolioPicker = report?.scopeKind === 'portfolio' && !report.portfolioId;
  const projectsQuery = useProjectsList({ enabled: report?.scopeKind === 'project' });
  const groupsQuery = useProjectGroups({ enabled: report?.scopeKind === 'portfolio' });

  const previewProjects = useMemo<readonly PreviewOption[]>(
    () =>
      (projectsQuery.data?.items ?? []).map((p) => ({
        id: p.id,
        name: p.name,
        code: p.code ?? null,
        color: p.color ?? null,
      })),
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

  const waitingForProjectScope = Boolean(needsProjectPicker && projectsQuery.isPending);

  const scopeContext = useMemo<DashboardScopeContext>(() => {
    if (!report) return { kind: 'company' };
    if (report.scopeKind === 'personal') {
      return { kind: 'personal' };
    }
    if (report.scopeKind === 'project') {
      const pid = report.projectId ?? (effectivePreviewProjectId || undefined);
      return pid ? { kind: 'project', projectId: pid } : { kind: 'company' };
    }
    if (report.scopeKind === 'portfolio') {
      const pid =
        report.portfolioId ?? (previewPortfolioId === 'all' ? undefined : previewPortfolioId);
      // При дефолтном «Все портфели» передаём контекст компании (все доступные проекты/портфели),
      // иначе `{ kind: 'portfolio' }` без `portfolioId` даёт на сервере `WHERE false` (#1919).
      return pid ? { kind: 'portfolio', portfolioId: pid } : { kind: 'company' };
    }
    return { kind: 'company' };
  }, [effectivePreviewProjectId, previewPortfolioId, report]);

  const previewLoading =
    (needsProjectPicker && projectsQuery.isPending) ||
    (needsPortfolioPicker && groupsQuery.isPending);
  const previewError =
    (needsProjectPicker && projectsQuery.isError) || (needsPortfolioPicker && groupsQuery.isError);
  const retryPreviewScope = useCallback(() => {
    if (needsProjectPicker) void projectsQuery.refetch();
    if (needsPortfolioPicker) void groupsQuery.refetch();
  }, [groupsQuery, needsPortfolioPicker, needsProjectPicker, projectsQuery]);

  return {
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
  };
}

/** Собирает `DashboardRuntimeContextValue` для полотна отчёта (запросы, drill-down, медиа, экспорт `.xlsx`). */
export function useReportCanvasRuntime({
  report,
  scopeContext,
  waitingForProjectScope,
  sources,
  builderSchema,
}: {
  report: ReportDetail | undefined;
  scopeContext: DashboardScopeContext;
  waitingForProjectScope: boolean;
  sources: DashboardSourcesResponse | undefined;
  builderSchema: BiBuilderSchemaResponse | undefined;
}) {
  const rawUploadMedia = useMemo(
    () => (report?.canEdit ? (file: File) => uploadReportMedia(report.id, file) : undefined),
    [report?.canEdit, report?.id],
  );
  const media = useSignedMediaUrls(report?.mediaUrls, rawUploadMedia);
  const runReportExport = useCallback(
    (options?: ExportReportBody) =>
      exportReportXlsx(report!.id, report!.title, {
        ...(options?.widgetId ? { widgetId: options.widgetId } : {}),
        ...(options?.period ? { period: options.period } : {}),
        ...(options?.customRange ? { customRange: options.customRange } : {}),
        ...(options?.filters ? { filters: options.filters } : {}),
        scopeContext,
      }),
    [report, scopeContext],
  );
  const { exportXlsx, exportPending } = useSessionXlsxExport(report ? runReportExport : undefined);

  const runtime = useMemo(
    () => ({
      queryPrefix: `report:${report?.id ?? 'none'}`,
      queriesEnabled: !waitingForProjectScope,
      queryWidget: (body: Parameters<typeof queryReportWidget>[1], signal?: AbortSignal) =>
        queryReportWidget(report!.id, body, signal),
      drilldownWidget: (body: Parameters<typeof drilldownReportWidget>[1], signal?: AbortSignal) =>
        drilldownReportWidget(report!.id, body, signal),
      uploadMedia: media.uploadMedia,
      resolveFileUrl: media.resolveFileUrl,
      onOpenEntityCard: openDashboardEntityCard,
      exportXlsx,
      sources,
      builderSchema,
      scopeContext,
      allowCompanyWidgets: report?.scopeKind !== 'project',
    }),
    [
      builderSchema,
      exportXlsx,
      media.resolveFileUrl,
      media.uploadMedia,
      report,
      scopeContext,
      sources,
      waitingForProjectScope,
    ],
  );

  return { runtime, exportPending };
}
