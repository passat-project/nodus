import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Plus, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import {
  CARD_TAB_LIMITS,
  ui,
  type CardTabSource,
  type PinnedCardTab,
  type ReportDetail,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';

import { api } from '../api-client.js';
import { reportKeys } from '../api/reports-keys.js';
import { useRegistries } from '../registries/api/registries-api.js';
import { useCatalogSavedViews } from '../views/list-ext/saved-views-api.js';
import { CardTabSourceFields, useCardTabDraft } from './card-tab-source-fields.js';
import type { CardTabHostContext } from './card-tabs-model.js';
import { useProjectReportOptions } from './use-project-report-options.js';

/**
 * Компактное окно добавления вкладки-источника из меню «+» карточки проекта (#637, #1466):
 * - подключает реестр, сохранённый список или проектный отчёт/шаблон;
 * - для руководства проекта (`canCreateProjectReport`) позволяет создать собственный
 *   редактируемый отчёт этого проекта (`section: 'project'`) с нуля или на базе выбранного шаблона.
 */
export function CardAddTabDialog({
  open,
  onOpenChange,
  host,
  currentCount,
  onlySources,
  title = ui.cardSourceTabs.addRegistryTab,
  canCreateProjectReport = false,
  onAdd,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  host: CardTabHostContext;
  currentCount: number;
  onlySources?: readonly CardTabSource['kind'][];
  title?: string;
  canCreateProjectReport?: boolean;
  onAdd: (tab: PinnedCardTab) => void;
}) {
  const queryClient = useQueryClient();
  const [creatingOwn, setCreatingOwn] = useState(false);
  const projectId = host.hostKind === 'project' ? host.recordId : undefined;
  const isReportOnly = onlySources?.length === 1 && onlySources[0] === 'report';
  const { data: registries = [] } = useRegistries({ enabled: open && !isReportOnly });
  const { data: savedViews = [] } = useCatalogSavedViews(undefined, open && !isReportOnly);
  const { data: projectReports = [] } = useProjectReportOptions({
    enabled: open && host.hostKind === 'project',
    projectId,
  });
  const draft = useCardTabDraft({
    hostKind: host.hostKind,
    hostContext: host,
    onlySources,
    registries,
    savedViews,
    reports: projectReports,
  });

  const canSubmit = currentCount < CARD_TAB_LIMITS.personal && draft.canBuild;

  const handleSubmit = () => {
    if (!canSubmit) return;
    const nextTab = draft.buildTab('my');
    if (!nextTab) return;
    onAdd(nextTab);
    draft.resetTitle();
    onOpenChange(false);
  };

  /** Создаёт собственный редактируемый отчёт текущего проекта (`section: 'project'`) и открывает его вкладкой. */
  const handleCreateOwnProjectReport = async () => {
    if (!projectId || creatingOwn || currentCount >= CARD_TAB_LIMITS.personal) return;
    setCreatingOwn(true);
    try {
      const selectedTemplate = projectReports.find((r) => r.id === draft.effectiveReportId);
      const created = await api<ReportDetail>('/reports', {
        method: 'POST',
        body: {
          section: 'project',
          scopeKind: 'project',
          projectId,
          title: (
            draft.displayedTitle.trim() ||
            selectedTemplate?.title ||
            ui.reports.projectTab.ownReportBadge
          ).slice(0, 120),
          ...(selectedTemplate ? { sourceReportId: selectedTemplate.id } : {}),
        },
      });
      // Синхронно прогреваем кэш нового проектного отчёта и обновляем списки вкладок без F5.
      queryClient.setQueryData(reportKeys.detail(created.id), created);
      void queryClient.invalidateQueries({ queryKey: reportKeys.lists() });
      // Обрезаем название вкладки до лимита схемы `CARD_TAB_LIMITS.titleMax` (W16-11),
      // иначе сохранение prefs пользователя с длинным заголовком отчёта получит 400.
      const tabTitle =
        created.title.trim().slice(0, CARD_TAB_LIMITS.titleMax) ||
        ui.reports.projectTab.ownReportBadge;
      onAdd({
        id: `my-${crypto.randomUUID()}`,
        title: tabTitle,
        source: { kind: 'report', reportId: created.id, scope: 'project' },
      });
      draft.resetTitle();
      onOpenChange(false);
    } catch {
      toast.error(ui.reports.labels.actionErrorToast);
    } finally {
      setCreatingOwn(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        onInteractOutside={(event) => event.preventDefault()}
        aria-describedby={undefined}
        className="flex max-w-md flex-col gap-5 p-5"
      >
        <DialogHeader className="shrink-0">
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>

        <CardTabSourceFields
          hostKind={host.hostKind}
          hostContext={host}
          draft={draft}
          columns={1}
        />

        {canCreateProjectReport && isReportOnly && projectId ? (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/25 px-3 py-2">
            <span className="text-xs text-muted-foreground">
              {ui.reports.projectTab.ownReportBadge}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5"
              disabled={creatingOwn || currentCount >= CARD_TAB_LIMITS.personal}
              onClick={() => void handleCreateOwnProjectReport()}
            >
              <Sparkles className="size-3.5" strokeWidth={1.75} />
              {ui.reports.projectTab.createOwn}
            </Button>
          </div>
        ) : null}

        <DialogFooter className="shrink-0">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            {ui.common.cancel}
          </Button>
          <Button type="button" className="gap-1.5" disabled={!canSubmit} onClick={handleSubmit}>
            <Plus className="size-3.5" strokeWidth={2} />
            <span className="leading-none pt-px">{ui.cardSourceTabs.openTab}</span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
