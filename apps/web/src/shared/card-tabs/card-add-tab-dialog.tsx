import { Plus } from 'lucide-react';
import { CARD_TAB_LIMITS, ui, type CardTabSource, type PinnedCardTab } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';

import { useRegistries } from '../registries/api/registries-api.js';
import { useCatalogSavedViews } from '../views/list-ext/saved-views-api.js';
import { useProjectReportOptions } from './card-report-tab.js';
import { CardTabSourceFields, useCardTabDraft } from './card-tab-source-fields.js';
import type { CardTabHostContext } from './card-tabs-model.js';

/**
 * Компактное окно добавления личной вкладки-реестра из меню «+» карточки проекта (#637):
 * переиспользует те же поля `CardTabSourceFields`, что и поповер задачи/письма.
 */
export function CardAddTabDialog({
  open,
  onOpenChange,
  host,
  currentCount,
  onlySources,
  title = ui.cardSourceTabs.addRegistryTab,
  onAdd,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  host: CardTabHostContext;
  currentCount: number;
  onlySources?: readonly CardTabSource['kind'][];
  title?: string;
  onAdd: (tab: PinnedCardTab) => void;
}) {
  const { data: registries = [] } = useRegistries({ enabled: open });
  const { data: savedViews = [] } = useCatalogSavedViews(undefined, open);
  const { data: projectReports = [] } = useProjectReportOptions(
    open && host.hostKind === 'project',
  );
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
