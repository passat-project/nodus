import type { StageRow } from '../workflow/workflow.repository.js';
import { requiresWindow } from '../workflow/engine/transition-execution-helpers.js';
import type { TransitionDef } from '../workflow/transition-rules.js';

/** Сводка входящих переходов стадии для массовой смены статуса в журнале задач (#1970). */
export interface StageBulkTransitionMeta {
  /** Стадии того же маршрута, из которых есть переход без обязательного окна. */
  bulkDirectFromStageIds: string[];
  /** Стадии того же маршрута, из которых ведут только переходы с обязательным окном. */
  bulkFormOnlyFromStageIds: string[];
}

/**
 * Вычисляет для каждой живой стадии маршрута карту допустимости массовых переходов:
 * отделяет прямые переходы без обязательной формы (`!requiresWindow`) от переходов,
 * которые гарантированно упадут `WORKFLOW_TRANSITION_FORM_INVALID` при массовом вызове.
 */
export function computeStageBulkTransitionMap(
  stages: readonly Pick<StageRow, 'id'>[],
  transitions: readonly Pick<TransitionDef, 'fromStageId' | 'toStageId' | 'form' | 'rules'>[],
): Map<string, StageBulkTransitionMeta> {
  const allStageIds = stages.map((stage) => stage.id);
  const directByTarget = new Map<string, Set<string>>();
  const formByTarget = new Map<string, Set<string>>();

  for (const stage of stages) {
    directByTarget.set(stage.id, new Set());
    formByTarget.set(stage.id, new Set());
  }

  for (const transition of transitions) {
    const directSet = directByTarget.get(transition.toStageId);
    const formSet = formByTarget.get(transition.toStageId);
    if (!directSet || !formSet) continue;

    const fromIds =
      transition.fromStageId === null
        ? allStageIds.filter((id) => id !== transition.toStageId)
        : transition.fromStageId === transition.toStageId
          ? []
          : [transition.fromStageId];

    const needsForm = requiresWindow(transition as TransitionDef);
    const bucket = needsForm ? formSet : directSet;
    for (const fromId of fromIds) {
      bucket.add(fromId);
    }
  }

  const result = new Map<string, StageBulkTransitionMeta>();
  for (const stage of stages) {
    const direct = directByTarget.get(stage.id)!;
    const formOnly = [...formByTarget.get(stage.id)!].filter((id) => !direct.has(id));
    result.set(stage.id, {
      bulkDirectFromStageIds: [...direct],
      bulkFormOnlyFromStageIds: formOnly,
    });
  }
  return result;
}
