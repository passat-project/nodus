import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BarChart3 } from 'lucide-react';
import { toast } from 'sonner';
import {
  ui,
  type BiBuilderSchemaResponse,
  type DashboardSourcesResponse,
  type DrilldownQueryBody,
  type DrilldownResponse,
  type ExportReportBody,
  type ReportDetail,
  type SaveDashboardBody,
  type WidgetQueryBody,
  type WidgetQueryResult,
} from '@nodus/contracts';
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@nodus/ui/components/empty';
import { Spinner } from '@nodus/ui/components/spinner';

import { api, apiBlob, apiUpload } from '../api-client.js';
import { homeKeys } from '../api/home-keys.js';
import { reportsAvailable } from '../api/reports-available.js';
import { reportKeys } from '../api/reports-keys.js';
import {
  DashboardCanvas,
  openDashboardEntityCard,
  useSignedMediaUrls,
} from '../dashboard/index.js';
import { downloadBlobFile } from '../lib/download-blob.js';

export { useProjectReportOptions } from './use-project-report-options.js';

/**
 * Содержимое вкладки `kind: 'report'` внутри карточки проекта (#1466):
 * рендерит общий `DashboardCanvas` с принудительной рамкой `scopeContext: { kind: 'project', projectId }`
 * (закрытые данные других проектов сюда не попадают).
 */
export function CardReportTabBody({
  reportId,
  projectId,
}: {
  reportId: string;
  projectId: string;
}) {
  const qc = useQueryClient();
  const detailQuery = useQuery({
    queryKey: reportKeys.detail(reportId),
    queryFn: ({ signal }) => api<ReportDetail>(`/reports/${reportId}`, { signal }),
    enabled: reportsAvailable(),
    staleTime: 30_000,
    retry: false,
  });

  const report = detailQuery.data;
  const canEditOwnProjectReport = Boolean(
    report && report.section === 'project' && report.projectId === projectId && report.canEdit,
  );

  const sourcesQuery = useQuery({
    queryKey: homeKeys.sources(),
    queryFn: ({ signal }) => api<DashboardSourcesResponse>('/home/sources', { signal }),
    enabled: canEditOwnProjectReport,
    staleTime: 120_000,
  });

  const builderSchemaQuery = useQuery({
    queryKey: reportKeys.builderSchema(),
    queryFn: ({ signal }) => api<BiBuilderSchemaResponse>('/reports/builder/schema', { signal }),
    enabled: canEditOwnProjectReport,
    staleTime: 120_000,
  });

  // Передаём targetId в variables, чтобы при переключении вкладки ответ не переписал кэш чужого отчёта.
  const saveMutation = useMutation({
    mutationFn: ({ targetId, body }: { targetId: string; body: SaveDashboardBody }) =>
      api<ReportDetail>(`/reports/${targetId}/document`, { method: 'PUT', body }),
    onSuccess: (updated, vars) => {
      qc.setQueryData(reportKeys.detail(updated.id || vars.targetId), updated);
    },
  });

  const scopeContext = useMemo(() => ({ kind: 'project' as const, projectId }), [projectId]);

  const rawUploadMedia = useMemo(
    () =>
      canEditOwnProjectReport
        ? async (file: File) => {
            const form = new FormData();
            form.append('size', String(file.size));
            form.append('file', file);
            return apiUpload<{ fileId: string; url: string }>(`/reports/${reportId}/media`, form);
          }
        : undefined,
    [canEditOwnProjectReport, reportId],
  );
  const media = useSignedMediaUrls(report?.mediaUrls, rawUploadMedia);

  const runtime = useMemo(
    () => ({
      queryPrefix: `project-report:${projectId}:${reportId}`,
      queryWidget: (body: WidgetQueryBody, signal?: AbortSignal) =>
        api<WidgetQueryResult>(`/reports/${reportId}/widgets/query`, {
          method: 'POST',
          body: { ...body, scopeContext },
          signal,
        }),
      drilldownWidget: (body: DrilldownQueryBody, signal?: AbortSignal) =>
        api<DrilldownResponse>(`/reports/${reportId}/widgets/drilldown`, {
          method: 'POST',
          body,
          signal,
        }),
      uploadMedia: media.uploadMedia,
      resolveFileUrl: media.resolveFileUrl,
      onOpenEntityCard: openDashboardEntityCard,
      exportXlsx: async (opts?: ExportReportBody) => {
        try {
          toast.message(ui.reports.header.exportingToast);
          const { blob, fileName } = await apiBlob(`/reports/${reportId}/export.xlsx`, {
            method: 'POST',
            body: { ...(opts ?? {}), scopeContext },
          });
          downloadBlobFile(blob, fileName || 'project-report.xlsx');
          toast.success(ui.reports.header.exportedToast);
        } catch {
          toast.error(ui.reports.header.exportError);
        }
      },
      sources: sourcesQuery.data,
      builderSchema: builderSchemaQuery.data,
      scopeContext,
      allowCompanyWidgets: false,
    }),
    [
      builderSchemaQuery.data,
      media.resolveFileUrl,
      media.uploadMedia,
      projectId,
      reportId,
      scopeContext,
      sourcesQuery.data,
    ],
  );

  if (detailQuery.isLoading) {
    return (
      <div className="grid h-full place-items-center bg-card p-6">
        <Spinner className="size-5" />
      </div>
    );
  }

  // Проектный отчёт принадлежит конкретному проекту: в карточке чужого проекта не рендерим (W16-10).
  const belongsToOtherProject = Boolean(
    report && report.section === 'project' && report.projectId !== projectId,
  );

  if (detailQuery.isError || !report || belongsToOtherProject) {
    return (
      <div className="flex h-full items-center justify-center bg-card p-6">
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <BarChart3 strokeWidth={1.75} />
            </EmptyMedia>
            <EmptyTitle>{ui.cardSourceTabs.reportUnavailable}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto bg-background p-3">
      <DashboardCanvas
        key={`${projectId}:${report.id}`}
        resetKey={`${projectId}:${report.id}`}
        document={report.document}
        revision={report.revision}
        canEdit={canEditOwnProjectReport}
        runtime={runtime}
        onSaveDocument={
          canEditOwnProjectReport
            ? (body) => saveMutation.mutateAsync({ targetId: reportId, body })
            : undefined
        }
        onReloadDocument={() => void detailQuery.refetch()}
        compact
      />
    </div>
  );
}
