import { Fragment, useState } from 'react';
import { Check, Loader2, Lock, MoreHorizontal, X } from 'lucide-react';
import type { TaskDetail } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { AdaptiveSheet } from '../../../shared/ui/adaptive-sheet.js';
import { stageTone } from '../../../shared/ui/board/stage-tone.js';
import {
  MobileSlotSheetRow,
  ProcessButtonSlot,
  processSlotLabels,
  type ProcessSlotItem,
} from '../../../shared/workflow/process-button-slot.js';
import { TaskTimerButton } from './task-time.js';

/** Десктопные слоты панели действий задачи (вынесены по I5 ≤ 300 строк). */
export function DesktopTaskActionBar({
  task,
  closed,
  negative,
  primaryItem,
  mainActionItem,
  withdrawItem,
  secondaryItems,
  actionItems,
  pressStatusNode,
  showTime,
}: {
  task: TaskDetail;
  closed: boolean;
  negative: boolean;
  primaryItem: ProcessSlotItem | null;
  mainActionItem: ProcessSlotItem | null;
  withdrawItem: ProcessSlotItem | null;
  secondaryItems: readonly ProcessSlotItem[];
  actionItems: readonly ProcessSlotItem[];
  pressStatusNode?: React.ReactNode;
  showTime: boolean;
}) {
  return (
    <>
      {closed ? (
        <span
          className={cn(
            'inline-flex h-9 shrink-0 items-center gap-2 rounded-md border px-3 text-sm font-medium',
            negative ? stageTone.danger.chip : stageTone.success.chip,
          )}
        >
          {negative ? (
            <X className="size-4" strokeWidth={2} />
          ) : (
            <Check className="size-4" strokeWidth={2} />
          )}
          {task.stage.name}
        </span>
      ) : null}
      {primaryItem ? (
        <ProcessButtonSlot items={[primaryItem]} main slotLabel={primaryItem.name} />
      ) : null}
      {mainActionItem ? (
        <ProcessButtonSlot items={[mainActionItem]} main slotLabel={mainActionItem.name} />
      ) : null}
      {withdrawItem ? (
        <ProcessButtonSlot items={[withdrawItem]} slotLabel={withdrawItem.name} />
      ) : null}
      {secondaryItems.length > 0 ? (
        <ProcessButtonSlot items={secondaryItems} slotLabel={processSlotLabels.secondary} />
      ) : null}
      {actionItems.length > 0 ? (
        <ProcessButtonSlot items={actionItems} slotLabel={processSlotLabels.actions} />
      ) : null}
      {pressStatusNode}
      <span data-bar-spacer="" className="ml-auto" />
      {showTime ? <TaskTimerButton task={task} /> : null}
    </>
  );
}

export interface MobileTaskActionBarProps {
  /** Текущая задача. */
  task: TaskDetail;
  /** Задача в финальном статусе. */
  closed: boolean;
  /** Финальный статус — отмена или отказ. */
  negative: boolean;
  /** Главная кнопка перехода/действия. */
  primaryItem: ProcessSlotItem | null;
  /** Все остальные переходы и действия (открываются в полноширинной шторке снизу). */
  extraItems: readonly ProcessSlotItem[];
  /** Показывать ли таймер учёта времени справа. */
  showTime: boolean;
  /** Необязательный чип статуса коллективного голосования. */
  pressStatusNode?: React.ReactNode;
}

/**
 * Стабильная однострочная нижняя панель действий мобильной карточки задачи (#1283):
 * - Никогда не переносится на 2–3 строки и не сдвигает таймер при смене кнопок;
 * - Главная кнопка занимает доступное пространство слева, все остальные переходы
 *   («Приостановить», «Отменить» и действия процесса) открываются по кнопке `⋯`
 *   в полноширинном `AdaptiveSheet` снизу экрана;
 * - Таймер всегда закреплён в фиксированном правом слоте.
 */
export function MobileTaskActionBar({
  task,
  closed,
  negative,
  primaryItem,
  extraItems,
  pressStatusNode,
}: MobileTaskActionBarProps) {
  const [sheetOpen, setSheetOpen] = useState(false);
  const orderedExtra = [
    ...extraItems.filter((item) => !item.rare),
    ...extraItems.filter((item) => item.rare),
  ];
  const firstRareIndex = orderedExtra.findIndex((item) => item.rare);
  const hasAny =
    closed || Boolean(primaryItem) || Boolean(pressStatusNode) || orderedExtra.length > 0;

  if (!hasAny) {
    return <span data-mobile-action-empty="" className="hidden" />;
  }

  return (
    <>
      <div className="flex w-full min-w-0 flex-nowrap items-center gap-2">
        {closed ? (
          <span
            className={cn(
              'inline-flex h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-xl border px-3.5 text-sm font-medium',
              negative ? stageTone.danger.chip : stageTone.success.chip,
            )}
          >
            {negative ? (
              <X className="size-4 shrink-0" strokeWidth={2} />
            ) : (
              <Check className="size-4 shrink-0" strokeWidth={2} />
            )}
            <span className="truncate">{task.stage.name}</span>
          </span>
        ) : primaryItem ? (
          primaryItem.pressNode ? (
            <div className="min-w-0 flex-1">{primaryItem.pressNode}</div>
          ) : (
            <button
              type="button"
              aria-busy={primaryItem.running || undefined}
              data-blocked={primaryItem.blocked || undefined}
              aria-label={primaryItem.name}
              title={
                primaryItem.blocked && primaryItem.blockedText
                  ? primaryItem.blockedText
                  : (primaryItem.title ?? primaryItem.name)
              }
              onClick={primaryItem.onSelect}
              className={cn(
                'inline-flex h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-xl px-3.5 text-sm font-medium transition-colors',
                primaryItem.blocked
                  ? 'border border-border/80 bg-muted/40 text-muted-foreground active:bg-muted/70'
                  : 'bg-primary text-primary-foreground active:bg-primary-hover',
              )}
            >
              {primaryItem.running ? (
                <Loader2 className="size-4 shrink-0 animate-spin" strokeWidth={1.75} />
              ) : primaryItem.blocked ? (
                <Lock data-mobile-primary-lock="" className="size-4 shrink-0" strokeWidth={1.75} />
              ) : (
                primaryItem.icon
              )}
              <span className="truncate whitespace-nowrap">{primaryItem.name}</span>
            </button>
          )
        ) : (
          <span className="flex-1" />
        )}

        {pressStatusNode ? <div className="shrink-0">{pressStatusNode}</div> : null}

        {orderedExtra.length > 0 ? (
          <button
            type="button"
            aria-label={ui.mobile.card.moreProcessActions}
            aria-expanded={sheetOpen}
            title={ui.mobile.card.moreProcessActions}
            onClick={() => setSheetOpen(true)}
            className="flex size-11 shrink-0 items-center justify-center rounded-xl border border-border bg-card text-foreground transition-colors active:bg-accent"
          >
            <MoreHorizontal className="size-5" strokeWidth={1.75} />
          </button>
        ) : null}
      </div>

      {orderedExtra.length > 0 ? (
        <AdaptiveSheet
          open={sheetOpen}
          onOpenChange={setSheetOpen}
          title={ui.mobile.sheet.taskActionsTitle}
        >
          <div className="flex flex-col gap-0.5 p-2">
            {orderedExtra.map((item, index) => (
              <Fragment key={item.id}>
                {index === firstRareIndex && firstRareIndex > 0 ? (
                  <div className="my-1 h-px bg-border" />
                ) : null}
                <MobileSlotSheetRow item={item} onClose={() => setSheetOpen(false)} />
              </Fragment>
            ))}
          </div>
        </AdaptiveSheet>
      ) : null}
    </>
  );
}
