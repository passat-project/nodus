import { Lock, Zap } from 'lucide-react';
import type { TransitionBlockReason, WorkflowAction, WorkflowTransition } from '@nodus/contracts';
import { splitTransitionBlockers, ui } from '@nodus/contracts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';

import { gateReasonsText } from '../../../shared/tasks/transition-error.js';
import {
  PROCESS_SLOT_MENU_CLASS,
  ProcessButtonSlot,
  processSlotLabels,
  type ProcessSlotItem,
} from '../../../shared/workflow/process-button-slot.js';
import { ProcessSlotRow } from '../../../shared/workflow/process-slot-row.js';
import { transitionIconFor } from '../../../shared/workflow/transition-icon.js';

/** Преобразует переход проекта в элемент слота десктопной панели маршрута (#1453):
 *  замок и причина ставятся только на внешние блокеры, а не на поля, заполняемые в окне. */
export function buildProjectTransitionSlot({
  transition,
  canEdit = true,
  running,
  onHoverChange,
  onSelect,
}: {
  transition: WorkflowTransition;
  canEdit?: boolean;
  running: boolean;
  onHoverChange: (hovered: boolean) => void;
  onSelect: () => void;
}): ProcessSlotItem {
  const { external } = splitTransitionBlockers(transition.blockedBy, {
    canEdit,
    canLogTime: false,
    canCheck: false,
  });
  const blocked = external.length > 0;
  const Icon = transitionIconFor(transition.toStageState, transition.toStageOutcome);
  return {
    id: transition.id,
    name: transition.name,
    icon: <Icon className="size-4 shrink-0" strokeWidth={1.75} />,
    blocked,
    ...(blocked
      ? {
          blockedText: `${ui.tasks.processBlockedMissing} ${gateReasonsText(external)}`,
        }
      : {}),
    running,
    title: `${transition.name}: ${transition.toStageName}`,
    rare: transition.display === 'menu',
    onHoverChange,
    onSelect,
  };
}

/** Преобразует действие проекта без смены статуса в элемент слота десктопного меню (#1453). */
export function buildProjectActionSlot({
  action,
  canEdit = true,
  running,
  onSelect,
}: {
  action: WorkflowAction;
  canEdit?: boolean;
  running: boolean;
  onSelect: () => void;
}): ProcessSlotItem {
  const { external } = splitTransitionBlockers(action.blockedBy, {
    canEdit,
    canLogTime: false,
    canCheck: false,
  });
  const blocked = external.length > 0;
  return {
    id: action.id,
    name: action.name,
    icon: <Zap className="size-4 shrink-0" strokeWidth={1.75} />,
    blocked,
    ...(blocked
      ? { blockedText: `${ui.tasks.processBlockedMissing} ${gateReasonsText(external)}` }
      : {}),
    running,
    title: action.form ? `${action.name} — ${ui.tasks.actionOpensWindow}` : action.name,
    rare: action.display === 'menu',
    onSelect,
  };
}

/** Нижняя полоса кнопок диалога маршрута проекта (#856, #1453). */
export function ProjectRouteToolbar({
  active,
  primary,
  secondary,
  visibleActions,
  hasActionHandler,
  activeExternal,
  activeAutoRules,
  toSlotItem,
  toActionSlotItem,
}: {
  active: boolean;
  primary: WorkflowTransition | null;
  secondary: readonly WorkflowTransition[];
  visibleActions: readonly WorkflowAction[];
  hasActionHandler: boolean;
  activeExternal: readonly TransitionBlockReason[];
  activeAutoRules: readonly string[];
  toSlotItem: (transition: WorkflowTransition) => ProcessSlotItem;
  toActionSlotItem: (action: WorkflowAction) => ProcessSlotItem;
}) {
  const s = ui.projects.route;
  const hasControls = Boolean(primary) || secondary.length > 0 || visibleActions.length > 0;
  return (
    <div
      role="toolbar"
      aria-label={ui.projects.processBarAria}
      className="flex h-16 shrink-0 flex-nowrap items-center gap-2 border-t border-border bg-card px-5"
    >
      {!active ? (
        <span className="text-sm text-muted-foreground">{s.archivedHint}</span>
      ) : !hasControls ? (
        <span className="text-sm text-muted-foreground">{s.noTransitions}</span>
      ) : (
        <>
          <div className="flex shrink-0 items-center gap-1.5">
            {primary ? (
              <ProcessButtonSlot items={[toSlotItem(primary)]} main slotLabel={primary.name} />
            ) : null}
            {secondary.length > 0 ? (
              <ProcessButtonSlot
                items={secondary.map(toSlotItem)}
                slotLabel={processSlotLabels.secondary}
              />
            ) : null}
            {visibleActions.length > 0 && hasActionHandler ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label={s.actionsTrigger}
                    title={s.actionsTrigger}
                    className="inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-md text-primary transition-colors hover:bg-accent data-[state=open]:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                  >
                    <Zap className="size-4" strokeWidth={1.75} aria-hidden />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent side="top" align="start" className={PROCESS_SLOT_MENU_CLASS}>
                  {visibleActions.map((action) => (
                    <ProcessSlotRow key={action.id} item={toActionSlotItem(action)} />
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </div>
          {activeExternal.length > 0 ? (
            <span className="ml-auto flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              <Lock className="size-3.5 shrink-0 text-warning" strokeWidth={1.75} />
              <span className="truncate">
                {`${ui.tasks.processBlockedMissing} ${gateReasonsText(activeExternal)}`}
              </span>
            </span>
          ) : activeAutoRules.length > 0 ? (
            <span
              title={activeAutoRules.join(', ')}
              className="ml-auto inline-flex min-w-0 items-center gap-1 rounded border border-border bg-muted/50 px-2 py-0.5 font-mono text-label-sm text-muted-foreground"
            >
              <Zap className="size-3 shrink-0 text-primary" strokeWidth={2} />
              <span className="truncate">{`${s.autoBadge}: ${activeAutoRules[0]}`}</span>
            </span>
          ) : null}
        </>
      )}
    </div>
  );
}
