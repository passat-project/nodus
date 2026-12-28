import { useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import {
  effectiveWindowSections,
  isOpenState,
  requiredWindowSections,
  typeViewerOf,
  type ProcessType,
  type WorkflowDocument,
} from '@nodus/contracts';

import { useWorkflowDetail, workflowDetailOptions } from '../workflow/workflow-api.js';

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
 * Хук для канбана одного выбранного типа (`TaskKanban`, #1689, #1969):
 * проверяет право ручного создания типа, загружает его маршрут и возвращает
 * множество `stageId`, в которых допустима кнопка быстрого `+`.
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

/**
 * Хук для досок, показывающих один или несколько типов задач (`ProjectKanban`, #1969):
 * загружает маршруты видимых создаваемых типов (общий кэш `workflowDetailOptions`) и
 * объединяет все `stageId`, достижимые при быстром создании без 409/422.
 */
export function useQuickCreateStagesForTypes(
  processTypes: readonly ProcessType[] | undefined,
  typeIds: readonly string[],
): ReadonlySet<string> {
  const workflowIds = useMemo(() => {
    const requested = new Set(typeIds);
    const ids = new Set<string>();
    for (const type of processTypes ?? []) {
      if (!requested.has(type.id)) continue;
      if (!type.creatable || !typeViewerOf(type).canCreate) continue;
      if (type.workflowId) ids.add(type.workflowId);
    }
    return [...ids];
  }, [processTypes, typeIds]);

  const queries = useQueries({
    queries: workflowIds.map((id) => workflowDetailOptions(id)),
  });

  return useMemo(() => {
    const allowed = new Set<string>();
    for (const query of queries) {
      const set = quickCreateStageIdsOf(query.data?.document);
      if (!set) continue;
      for (const stageId of set) allowed.add(stageId);
    }
    return allowed;
  }, [queries]);
}
