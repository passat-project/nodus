import type {
  ConditionPredicate,
  WorkflowCondition,
  WorkflowDocument,
  WorkflowStep,
  WorkflowValidator,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import type { FieldBindingTargetReader } from '../../../projects/ports/field-binding-targets.port.js';
import { ProcessTypesRepository } from '../../types/process-types.repository.js';
import { WorkflowRepository } from '../workflow.repository.js';

/**
 * Серверные факты общей выборки (#635) для проверки публикации: предикаты
 * type_is/stage_is/folderTypeId ссылаются на живые типы, стадии их маршрутов
 * и виды папок — мёртвая ссылка ловится здесь, а не в рантайме кнопки.
 * Читается один раз на публикацию; без правил выборки в документе не
 * вызывается вовсе.
 */
export async function conditionFactsOf(
  deps: {
    types: ProcessTypesRepository;
    workflows: WorkflowRepository;
    nodeKinds: FieldBindingTargetReader;
  },
  document: WorkflowDocument,
  tx?: TransactionClient,
  opts?: { projectTypesOnly?: boolean },
): Promise<ConditionFacts> {
  const projectTypesOnly = opts?.projectTypesOnly === true;
  const [liveTypes, projectTypes, kinds] = await Promise.all([
    projectTypesOnly ? Promise.resolve([]) : deps.types.list('exclude'),
    deps.nodeKinds.projectTypes?.() ?? Promise.resolve([]),
    deps.nodeKinds.nodeKinds(),
  ]);
  const liveProjectTypes = projectTypes.filter((type) => !type.archived);
  const projectWorkflowByType = new Map(
    projectTypes
      .filter((type): type is typeof type & { workflowId: string } => Boolean(type.workflowId))
      .map((type) => [type.id, type.workflowId] as const),
  );
  // Живые типы для предиката `type_is`: типы процессов (задачи/письма) и типы проектов (#856).
  const conditionTypeFacts = new Set([
    ...liveTypes.map((type) => type.id),
    ...liveProjectTypes.map((type) => type.id),
  ]);

  // Стадии маршрутов типов из предикатов type_is: stage_is обязан указывать
  // на живой статус активного маршрута этого типа (процесса или проекта).
  const typeIds = [...new Set(typeIsIdsOf(document))];
  const conditionStageFacts = new Map<string, Set<string>>();
  for (const typeId of typeIds) {
    // Типы проектов живут в `projectWorkflowByType`; `workflowIdOf` бросает
    // 404 для отсутствующего типа процесса, поэтому обязательно `.catch(() => null)`.
    const workflowId = projectTypesOnly
      ? (projectWorkflowByType.get(typeId) ?? null)
      : (projectWorkflowByType.get(typeId) ??
        (await deps.types.workflowIdOf(typeId).catch(() => null)));
    const stages = workflowId ? await deps.workflows.findStages(workflowId, tx) : [];
    conditionStageFacts.set(typeId, new Set(stages.map((stage) => stage.id)));
  }

  // Живые виды папок и их показатели (#635, #557): архивный вид или удалённый показатель в выборке — ошибка.
  const liveKinds = kinds.filter((kind) => !kind.archived);
  const conditionNodeKindFacts = new Set(liveKinds.map((kind) => kind.id));
  const conditionIndicatorFacts = new Set(liveKinds.flatMap((kind) => kind.indicatorIds ?? []));

  return {
    conditionTypeFacts,
    conditionStageFacts,
    conditionNodeKindFacts,
    conditionIndicatorFacts,
  };
}

export interface ConditionFacts {
  conditionTypeFacts: ReadonlySet<string>;
  conditionStageFacts: ReadonlyMap<string, ReadonlySet<string>>;
  conditionNodeKindFacts: ReadonlySet<string>;
  conditionIndicatorFacts: ReadonlySet<string>;
}

/** Владелец выборок документа: кнопка-переход, действие (#633) или правило
 *  (#448) — условия, проверки и шаги. */
interface ConditionOwner {
  readonly conditions: readonly WorkflowCondition[];
  readonly validators: readonly WorkflowValidator[];
  readonly steps: readonly WorkflowStep[];
}

/** typeId из предикатов type_is всех выборок документа: условия и проверки
 *  кнопок и действий, условия правил (#448) и условия их шагов — публикация
 *  проверяет шаги той же грамматикой выборки (#634), включая вложенные «для
 *  каждой записи». Без шаговых условий стадии их типов не загрузились бы, и
 *  живой stage_is получил бы ложную ошибку `condition_stage_unknown`. */
function typeIsIdsOf(document: WorkflowDocument): string[] {
  const ids: string[] = [];
  const owners: readonly ConditionOwner[] = [
    ...document.transitions.map((t) => t.rules),
    ...(document.actions ?? []).map((a) => a.rules),
    ...(document.rules ?? []).map((rule) => ({
      conditions: rule.conditions,
      validators: [],
      steps: rule.steps,
    })),
  ];
  for (const owner of owners) {
    for (const condition of owner.conditions) {
      if (condition.kind === 'records') collectTypeIs(condition.query.where, ids);
    }
    for (const validator of owner.validators) {
      if (validator.kind === 'records') collectTypeIs(validator.query.where, ids);
    }
    for (const step of owner.steps) collectStepTypeIs(step, ids);
  }
  return ids;
}

function collectTypeIs(where: readonly ConditionPredicate[], ids: string[]): void {
  for (const predicate of where) {
    if (predicate.kind === 'type_is') ids.push(predicate.typeId);
    else if (predicate.kind === 'type_in') ids.push(...predicate.typeIds);
  }
}

/** Условие и целевая выборка шага (включая вложенные шаги «для каждой записи», #634/#448). */
function collectStepTypeIs(step: WorkflowStep, ids: string[]): void {
  if ('condition' in step && step.condition?.kind === 'records') {
    collectTypeIs(step.condition.query.where, ids);
  }
  if ('target' in step && step.target?.where) {
    collectTypeIs(step.target.where, ids);
  }
  if (step.kind === 'for_each') {
    for (const nested of step.steps) collectStepTypeIs(nested, ids);
  }
}
