import { Zap } from 'lucide-react';
import type { ProjectDetail, WorkflowAction, WorkflowTransition } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { gateReasonsText } from '../../../shared/tasks/transition-error.js';
import { groupProcessButtons } from '../../../shared/workflow/process-buttons.js';
import {
  ProcessButtonSlot,
  processSlotLabels,
  type ProcessSlotItem,
} from '../../../shared/workflow/process-button-slot.js';
import { transitionIconFor } from '../../../shared/workflow/transition-icon.js';
import { useProjectActions, useProjectTransitions } from '../api/project-transitions-api.js';
import { useProjectActionRunner, useProjectTransitionRunner } from './project-transition-runner.js';

/**
 * Нижняя полоса кнопок маршрута проекта (#856): растягивается на всю ширину
 * карточки под `CardTabAreas` (1–2 области) и боковой панелью канала.
 * Три слота слева без «⋯» (как в `TaskActionBar`): главная → второстепенные →
 * действия без смены статуса. При нуле доступных кнопок (в т.ч. в архиве или
 * у зрителя без прав) сама полоса не рендерится (0 px), а открытые диалоги
 * остаются смонтированными.
 */
export function ProjectProcessBar({ project }: { project: ProjectDetail }) {
  const active = project.archivedAt === null;
  const { data: transitions } = useProjectTransitions(project.id, active);
  const { data: actions } = useProjectActions(project.id, active);
  const transitionRunner = useProjectTransitionRunner(project);
  const actionRunner = useProjectActionRunner(project);

  const visibleTransitions = active ? (transitions ?? []) : [];
  const visibleActions = active ? (actions ?? []) : [];

  const { primary, visible, menu } = groupProcessButtons(visibleTransitions);
  const secondary = [...visible, ...menu];
  const orderedActions = [
    ...visibleActions.filter((action) => action.display !== 'menu'),
    ...visibleActions.filter((action) => action.display === 'menu'),
  ];
  // Главная кнопка одна: переход сильнее; если переходов нет — первое действие.
  const mainAction = !primary && secondary.length === 0 ? (orderedActions[0] ?? null) : null;
  const slotActions = mainAction
    ? orderedActions.filter((action) => action.id !== mainAction.id)
    : orderedActions;

  const transitionItem = (transition: WorkflowTransition): ProcessSlotItem => {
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
      running: transitionRunner.runningId === transition.id,
      title: `${transition.name}: ${transition.toStageName}`,
      rare: transition.display === 'menu',
      onSelect: () => transitionRunner.run(transition),
    };
  };

  const actionItem = (action: WorkflowAction): ProcessSlotItem => {
    const blocked = action.blockedBy.length > 0;
    return {
      id: action.id,
      name: action.name,
      icon: <Zap className="size-4 shrink-0" strokeWidth={1.75} />,
      blocked,
      ...(blocked
        ? { blockedText: `${ui.tasks.processBlockedMissing} ${gateReasonsText(action.blockedBy)}` }
        : {}),
      running: actionRunner.runningId === action.id,
      title: action.form ? `${action.name} — ${ui.tasks.actionOpensWindow}` : action.name,
      rare: action.display === 'menu',
      onSelect: () => actionRunner.run(action),
    };
  };

  const hasButtons =
    Boolean(primary) || Boolean(mainAction) || secondary.length > 0 || slotActions.length > 0;

  return (
    <>
      {transitionRunner.dialog}
      {actionRunner.dialog}
      {hasButtons ? (
        <div
          role="toolbar"
          aria-label={ui.projects.processBarAria}
          className="flex h-16 shrink-0 flex-nowrap items-center gap-1.5 border-t border-border bg-card px-5"
        >
          {primary ? (
            <ProcessButtonSlot items={[transitionItem(primary)]} main slotLabel={primary.name} />
          ) : null}
          {mainAction ? (
            <ProcessButtonSlot items={[actionItem(mainAction)]} main slotLabel={mainAction.name} />
          ) : null}
          {secondary.length > 0 ? (
            <ProcessButtonSlot
              items={secondary.map(transitionItem)}
              slotLabel={processSlotLabels.secondary}
            />
          ) : null}
          {slotActions.length > 0 ? (
            <ProcessButtonSlot
              items={slotActions.map(actionItem)}
              slotLabel={processSlotLabels.actions}
            />
          ) : null}
        </div>
      ) : null}
    </>
  );
}
