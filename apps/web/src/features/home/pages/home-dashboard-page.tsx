import { useMemo } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';
import { Permission, ui, type ExportReportBody } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { reportsAvailableForModules } from '../../../shared/api/reports-available.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import {
  DashboardCanvas,
  openDashboardEntityCard,
  useSignedMediaUrls,
} from '../../../shared/dashboard/index.js';
import {
  drilldownHomeWidget,
  exportHomeXlsx,
  queryHomeWidget,
  uploadHomeMedia,
  useCopyHomeToMyReports,
  useHomeBuilderSchema,
  useHomeDashboard,
  useHomeSources,
  useResetHomeDashboard,
  useSaveHomeDashboard,
} from '../api/home-dashboard-api.js';

/**
 * Корпоративный сайт-дашборд Главной (`/home`, #1201, #1466, ADR-0058):
 * работает на едином движке `DashboardCanvas` (`shared/dashboard`), поддерживает
 * все 11 видов виджетов (включая медиа-виджет адвент-календаря/галереи, Pivot,
 * мини-таблицу и 15 типов графиков), чистую ширину «Стандартная / Во всю ширину»
 * и копирование в «Мои отчёты».
 */
export function HomeDashboardPage() {
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const canEdit = user?.permissions?.includes(Permission.HOME_MANAGE) ?? false;
  const reportsEnabled = reportsAvailableForModules(user?.modules);

  const dashboardQuery = useHomeDashboard();
  const sourcesQuery = useHomeSources(canEdit);
  const builderSchemaQuery = useHomeBuilderSchema(canEdit);
  const saveMutation = useSaveHomeDashboard();
  const resetMutation = useResetHomeDashboard();
  const copyMutation = useCopyHomeToMyReports();
  const media = useSignedMediaUrls(
    dashboardQuery.data?.mediaUrls,
    canEdit ? uploadHomeMedia : undefined,
  );

  const runtime = useMemo(
    () => ({
      queryPrefix: 'home',
      queryWidget: queryHomeWidget,
      drilldownWidget: drilldownHomeWidget,
      uploadMedia: media.uploadMedia,
      resolveFileUrl: media.resolveFileUrl,
      onOpenEntityCard: openDashboardEntityCard,
      exportXlsx: async (options?: ExportReportBody) => {
        try {
          toast.message(ui.reports.header.exportingToast);
          await exportHomeXlsx(options);
          toast.success(ui.reports.header.exportedToast);
        } catch {
          toast.error(ui.reports.header.exportError);
        }
      },
      sources: sourcesQuery.data,
      builderSchema: builderSchemaQuery.data,
      scopeContext: { kind: 'company' as const },
      allowCompanyWidgets: true,
    }),
    [builderSchemaQuery.data, media.resolveFileUrl, media.uploadMedia, sourcesQuery.data],
  );

  if (dashboardQuery.isPending) {
    return (
      <div className="mx-auto w-full max-w-[1640px] space-y-4 px-4 pb-8 pt-2">
        <div className="h-9 w-72 max-w-full animate-pulse rounded-lg bg-muted" />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="node-panel h-28 animate-pulse bg-muted/50" />
          ))}
        </div>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
          <div className="node-panel h-72 animate-pulse bg-muted/50 md:col-span-8" />
          <div className="node-panel h-72 animate-pulse bg-muted/50 md:col-span-4" />
        </div>
      </div>
    );
  }

  if (dashboardQuery.isError || !dashboardQuery.data) {
    return (
      <div className="mx-auto flex w-full max-w-xl flex-col items-start gap-3 p-6">
        <p className="text-sm text-muted-foreground">{ui.home.dashboard.loadingError}</p>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => void dashboardQuery.refetch()}
        >
          {ui.home.dashboard.retry}
        </Button>
      </div>
    );
  }

  const handleCopyToMy = async () => {
    try {
      const created = await copyMutation.mutateAsync();
      toast.success(ui.reports.tree.copiedToMyToast);
      void navigate({ to: '/reports/my/$reportId', params: { reportId: created.id } } as never);
    } catch {
      toast.error(ui.home.dashboard.saveError);
    }
  };

  return (
    <DashboardCanvas
      resetKey="home"
      toastContext="home"
      document={dashboardQuery.data.document}
      revision={dashboardQuery.data.revision}
      canEdit={canEdit}
      runtime={runtime}
      onSaveDocument={(body) => saveMutation.mutateAsync(body)}
      onResetDocument={() => resetMutation.mutateAsync()}
      onReloadDocument={() => void dashboardQuery.refetch()}
      onCopyToMyReports={reportsEnabled ? () => void handleCopyToMy() : undefined}
      copyPending={copyMutation.isPending}
    />
  );
}
