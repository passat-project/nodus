import { useState, type ReactNode } from 'react';
import { Plus } from 'lucide-react';
import { CARD_TAB_LIMITS, ui, type CardTabSource, type PinnedCardTab } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';

import { useRegistries } from '../registries/api/registries-api.js';
import { useCatalogSavedViews } from '../views/list-ext/saved-views-api.js';
import { CardTabSourceFields, useCardTabDraft } from './card-tab-source-fields.js';
import type { CardTabHostContext } from './card-tabs-model.js';

/** Пропсы поповера «+» для добавления личной вкладки-источника в карточку (#637). */
export interface CardAddTabPopoverProps {
  host: CardTabHostContext;
  /** Текущее количество личных вкладок (для контроля лимита). */
  currentCount: number;
  /** Принудительно ограничить выбор источников (например, только `registry` в проекте). */
  onlySources?: readonly CardTabSource['kind'][];
  /** Необязательный кастомный триггер (иначе — стандартная иконка `+` полосы вкладок). */
  trigger?: ReactNode;
  /** Управляемое состояние открытия (опционально — для запуска из меню «+» проекта). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onAdd: (tab: PinnedCardTab) => void;
}

/**
 * Поповер «+» в полосе вкладок карточки (#637):
 * - открывает личную вкладку любого доступного источника в рамке места;
 * - рамки без проекта/папки заблокированы с понятной подсказкой;
 * - после добавления вкладка сохраняется в `personal.cardTabs` и сразу активируется.
 */
export function CardAddTabPopover({
  host,
  currentCount,
  onlySources,
  trigger,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  onAdd,
}: CardAddTabPopoverProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = controlledOnOpenChange ?? setInternalOpen;

  const { data: registries = [] } = useRegistries({ enabled: open });
  const { data: savedViews = [] } = useCatalogSavedViews(undefined, open);
  const draft = useCardTabDraft({
    hostKind: host.hostKind,
    hostContext: host,
    onlySources,
    registries,
    savedViews,
  });

  const canSubmit = currentCount < CARD_TAB_LIMITS.personal && draft.canBuild;

  const handleSubmit = () => {
    if (!canSubmit) return;
    const nextTab = draft.buildTab('my');
    if (!nextTab) return;
    onAdd(nextTab);
    draft.resetTitle();
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {trigger ?? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={ui.cardSourceTabs.addButtonAria}
            title={ui.cardSourceTabs.addButtonAria}
            className="text-muted-foreground hover:bg-accent"
          >
            <Plus className="size-4" strokeWidth={1.75} />
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-3.5">
        <div className="flex min-w-0 flex-col gap-3">
          <NodeLabel label={ui.cardSourceTabs.addTab} />
          <CardTabSourceFields
            hostKind={host.hostKind}
            hostContext={host}
            draft={draft}
            columns={1}
          />
          <Button
            type="button"
            size="sm"
            className="h-8 w-full gap-1.5"
            disabled={!canSubmit}
            onClick={handleSubmit}
          >
            <Plus className="size-3.5" strokeWidth={2} />
            <span className="leading-none pt-px">{ui.cardSourceTabs.openTab}</span>
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
