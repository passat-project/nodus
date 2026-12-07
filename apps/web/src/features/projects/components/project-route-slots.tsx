import { Zap } from 'lucide-react';
import type { WorkflowAction, WorkflowTransition } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { gateReasonsText } from '../../../shared/tasks/transition-error.js';
import type { ProcessSlotItem } from '../../../shared/workflow/process-button-slot.js';
import { transitionIconFor } from '../../../shared/workflow/transition-icon.js';

/** Преобразует переход проекта в элемент слота десктопной панели маршрута. */
export function buildProjectTransitionSlot({
  transition,
  running,
  onHoverChange,
  onSelect,
}: {
  transition: WorkflowTransition;
  running: boolean;
  onHoverChange: (hovered: boolean) => void;
  onSelect: () => void;
}): ProcessSlotItem {
  const blocked = transition.blockedBy.length > 0;
  const Icon = transitionIconFor(transition.toStageState, transition.toStageOutcome);
  return {
    id: transition.id,
    name: transition.name,
    icon: <Icon className="size-4 shrink-0" strokeWidth={1.75} />,
    blocked,
    ...(blocked
      ? {
          blockedText: `${ui.tasks.processBlockedMissing} ${gateReasonsText(transition.blockedBy)}`,
        }
      : {}),
    running,
    title: `${transition.name}: ${transition.toStageName}`,
    rare: transition.display === 'menu',
    onHoverChange,
    onSelect,
  };
}

/** Преобразует действие проекта без смены статуса в элемент слота десктопного меню. */
export function buildProjectActionSlot({
  action,
  running,
  onSelect,
}: {
  action: WorkflowAction;
  running: boolean;
  onSelect: () => void;
}): ProcessSlotItem {
  const blocked = action.blockedBy.length > 0;
  return {
    id: action.id,
    name: action.name,
    icon: <Zap className="size-4 shrink-0" strokeWidth={1.75} />,
    blocked,
    ...(blocked
      ? { blockedText: `${ui.tasks.processBlockedMissing} ${gateReasonsText(action.blockedBy)}` }
      : {}),
    running,
    title: action.form ? `${action.name} — ${ui.tasks.actionOpensWindow}` : action.name,
    rare: action.display === 'menu',
    onSelect,
  };
}
