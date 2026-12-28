import {
  splitTransitionBlockers,
  type TaskDetail,
  type TransitionWindowAccess,
  type WorkflowTransition,
} from '@nodus/contracts';

import { routeTransition } from '../../../shared/workflow/transition-window/window-can-unblock.js';

/** Ранг показа кнопки маршрута для выбора приоритетного перехода в работу. */
function displayRank(display: WorkflowTransition['display']): number {
  if (display === 'primary') return 0;
  if (display === 'button') return 1;
  return 2;
}

/** Проверяет, требует ли переход открытия окна заполнения полей/условий. */
export function needsActiveTransitionWindow(
  transition: WorkflowTransition,
  detail: TaskDetail,
): boolean {
  const route = routeTransition(transition, detail.access);
  const pressReturn = Boolean(
    detail.press?.completed &&
    detail.press.entries.length > 0 &&
    transition.toStageId === detail.press.stageId,
  );
  return (
    route === 'window' ||
    pressReturn ||
    Boolean(transition.form?.enabled) ||
    (transition.stepInputs?.length ?? 0) > 0
  );
}

/**
 * Выбирает оптимальный переход маршрута из текущей стадии в статус «В работе» (`active`)
 * для автоматического перевода задачи при запуске таймера (#1974):
 * 1. без внешних блокеров выше внешне заблокированных;
 * 2. обычный переход выше активного коллективного сбора отметок (`activePressTransitionId`);
 * 3. мгновенный переход без окна выше перехода с обязательной формой;
 * 4. выше приоритет показа кнопки (`primary` > `button` > `menu`).
 */
export function pickTransitionToActive(
  transitions: readonly WorkflowTransition[],
  access: TransitionWindowAccess,
  activePressTransitionId?: string | null,
): WorkflowTransition | null {
  const candidates = transitions.filter((transition) => transition.toStageState === 'active');
  if (candidates.length === 0) return null;

  const hasForm = (t: WorkflowTransition) =>
    Boolean(t.form?.enabled) || (t.stepInputs?.length ?? 0) > 0;

  return (
    [...candidates].sort((a, b) => {
      const extA = splitTransitionBlockers(a.blockedBy, access).external.length > 0 ? 1 : 0;
      const extB = splitTransitionBlockers(b.blockedBy, access).external.length > 0 ? 1 : 0;
      if (extA !== extB) return extA - extB;

      const pressA = activePressTransitionId && a.id === activePressTransitionId ? 1 : 0;
      const pressB = activePressTransitionId && b.id === activePressTransitionId ? 1 : 0;
      if (pressA !== pressB) return pressA - pressB;

      const formA = hasForm(a) ? 1 : 0;
      const formB = hasForm(b) ? 1 : 0;
      if (formA !== formB) return formA - formB;

      const blockedA = a.blockedBy.length > 0 ? 1 : 0;
      const blockedB = b.blockedBy.length > 0 ? 1 : 0;
      if (blockedA !== blockedB) return blockedA - blockedB;

      return displayRank(a.display) - displayRank(b.display);
    })[0] ?? null
  );
}
