import { useMemo } from 'react';
import {
  effectiveWindowSections,
  isOpenState,
  requiredWindowSections,
  typeViewerOf,
  type ProcessType,
  type WorkflowDocument,
} from '@nodus/contracts';

import { useWorkflowDetail } from '../../../shared/workflow/workflow-api.js';

/** Виды гейтов перехода, которые гарантированно не пройдены у только что созданной задачи. */
const UNSATISFIABLE_AT_CREATE_VALIDATORS = new Set([
  'result_present',
  'result_files',
  'time_logged',
]);

/**
 * Вычисляет множество `stageId` маршрута, в которых быстрое создание `+` на канбане
 * реально может создать задачу без гарантированного отказа `409`/`422` (#1969).
 *
 * Правила согласованы с серверным `resolveCreateStage` + `engine.execute`:
 * - стартовая открытая стадия маршрута (`isInitial`, иначе первая открытая);
 * - любая не-`closed` стадия, в которую из стартовой (или «из любого статуса»)
 *   существует прямой не-коллективный переход без обязательных разделов окна
 *   и без стартово-невыполнимых гейтов (итог, файлы итога, списанное время).
 *
 * Возвращает `null`, если документ маршрута ещё не загружен.
 */
export function quickCreateStageIdsOf(
  doc: WorkflowDocument | undefined,
): ReadonlySet<string> | null {
  if (!doc) return null;
  const openStages = doc.stages.filter((stage) => isOpenState(stage.systemState));
  const initial = openStages.find((stage) => stage.isInitial) ?? openStages[0];
  const allowed = new Set<string>();
  if (!initial) return allowed;

  allowed.add(initial.id);
  const stageById = new Map(doc.stages.map((stage) => [stage.id, stage]));

  for (const transition of doc.transitions) {
    const fromMatches = transition.fromStageId === initial.id || transition.fromStageId === null;
    if (!fromMatches) continue;
    const target = stageById.get(transition.toStageId);
    if (!target || target.systemState === 'closed' || target.id === initial.id) continue;
    // Коллективное нажатие требует кворума раунда и при создании из колонки вернёт 409.
    if (transition.press) continue;
    if (transition.rules.conditions.some((cond) => cond.kind === 'press_participant')) continue;
    // Переход с обязательным окном (например, обязательный комментарий) на создании вернёт 422.
    const effective = effectiveWindowSections(transition.form.enabled ? transition.form : null, {
      validators: transition.rules.validators,
    });
    if (requiredWindowSections(effective).length > 0) continue;
    // У только что созданной задачи нет итога, файлов итога и списанного времени.
    if (transition.rules.validators.some((v) => UNSATISFIABLE_AT_CREATE_VALIDATORS.has(v.kind))) {
      continue;
    }
    allowed.add(target.id);
  }

  return allowed;
}

/**
 * Хук для канбана задач (#1689, #1969): проверяет, разрешено ли ручное создание для
 * выбранного типа, загружает его маршрут и возвращает множество `stageId`, где `+` допустим.
 */
export function useQuickCreateStages(
  processTypes: readonly ProcessType[] | undefined,
  typeId: string | undefined,
): ReadonlySet<string> | null {
  const selectedType = (processTypes ?? []).find((t) => t.id === typeId);
  const canCreate = Boolean(selectedType?.creatable && typeViewerOf(selectedType).canCreate);
  const { data: workflow } = useWorkflowDetail(
    canCreate ? (selectedType?.workflowId ?? null) : null,
  );
  return useMemo(
    () => (canCreate ? quickCreateStageIdsOf(workflow?.document) : null),
    [canCreate, workflow?.document],
  );
}
