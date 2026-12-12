import type {
  ProcessCategory,
  TransitionWindowAccess,
  WorkflowAction,
  WorkflowTransition,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import type {
  WorkflowActivePress,
  WorkflowActor,
  WorkflowActorSubject,
} from '../../../../core/ports/workflow-entity.port.js';
import type { ConditionEvaluator } from '../conditions/evaluator.service.js';
import type { LoadedWorkflow, StageRow, WorkflowRepository } from '../workflow.repository.js';
import { approverContext } from './approver-context.js';
import type { WorkflowEntityRegistry } from './entity-adapter.registry.js';
import { createConditionBatchCache } from '../conditions/evaluator.service.js';
import { engineGates } from './gate-runtime.js';
import { actionOptions, transitionOptions } from './transition-availability.js';
import { DomainException } from '../../../../core/errors/domain-exception.js';

/** Субъект адаптера с правами актора для движка. */
type EngineSubject = WorkflowActorSubject & { permissions: readonly string[] };

/** Пакет доступных кнопок записи: переходы, действия и активные кнопки сбора. */
export interface AvailableBundle {
  transitions: WorkflowTransition[];
  actions: WorkflowAction[];
  pressTransitionIds: ReadonlySet<string>;
  /** Сводка открытого раунда коллективной кнопки текущей стадии (#1360). */
  activePress?: WorkflowActivePress | null;
  /** Права актора на заполнение разделов окна перехода (#1441). */
  windowAccess?: TransitionWindowAccess;
  /** Стадия последнего завершённого раунда сбора — возврат открывает окно `pressReturn` (#1441). */
  completedPressStageId?: string | null;
}

/** Зависимости расчёта доступных кнопок маршрута (одиночного и батчевого, PERF-01). */
export interface AvailableButtonsDeps {
  workflows: WorkflowRepository;
  adapters: WorkflowEntityRegistry;
  conditions: ConditionEvaluator;
}

/** Поиск стадии маршрута по id с 404 при отсутствии. */
function findStage(workflow: LoadedWorkflow, id: string): StageRow {
  const stage = workflow.stages.find((s) => s.id === id);
  if (!stage) throw DomainException.notFound('Stage not found');
  return stage;
}

/** Доступные переходы текущего статуса для одной записи. */
export async function computeAvailableTransitions(
  deps: AvailableButtonsDeps,
  tx: TransactionClient,
  entityId: string,
  category: ProcessCategory,
  actor: WorkflowActor,
): Promise<WorkflowTransition[]> {
  const base = await deps.adapters.get(category).subject(tx, entityId, actor);
  const subject: EngineSubject = { ...base, permissions: actor.permissions };
  const workflow = await deps.workflows.load(subject.workflowId, tx);
  const gates = await engineGates(
    deps.conditions,
    tx,
    workflow,
    subject,
    entityId,
    category,
    actor,
    true,
  );
  return transitionOptions(
    workflow,
    subject,
    approverContext(workflow, subject, gates.validatorReason, gates.conditionsPass),
    (id) => findStage(workflow, id),
    gates,
  );
}

/** Доступные действия текущего статуса без смены стадии для одной записи. */
export async function computeAvailableActions(
  deps: AvailableButtonsDeps,
  tx: TransactionClient,
  entityId: string,
  category: ProcessCategory,
  actor: WorkflowActor,
): Promise<WorkflowAction[]> {
  const base = await deps.adapters.get(category).subject(tx, entityId, actor);
  const subject: EngineSubject = { ...base, permissions: actor.permissions };
  const workflow = await deps.workflows.load(subject.workflowId, tx);
  const gates = await engineGates(
    deps.conditions,
    tx,
    workflow,
    subject,
    entityId,
    category,
    actor,
    true,
  );
  return actionOptions(workflow, subject, gates);
}

/**
 * Батч-вычисление переходов, действий и коллективных кнопок для страницы записей
 * (PERF-01): каждый уникальный маршрут грузится 1 раз, `subjectBatch` вызывается
 * единожды на страницу, а `engineGates` считается один раз на запись вместо 2×N.
 */
export async function computeAvailableBundleBatch(
  deps: AvailableButtonsDeps,
  tx: TransactionClient,
  entityIds: readonly string[],
  category: ProcessCategory,
  actor: WorkflowActor,
): Promise<Map<string, AvailableBundle>> {
  const out = new Map<string, AvailableBundle>();
  if (entityIds.length === 0) return out;
  const adapter = deps.adapters.get(category);
  const rawSubjects = adapter.subjectBatch
    ? await adapter.subjectBatch(tx, entityIds, actor)
    : new Map(
        await Promise.all(
          entityIds.map(async (id) => [id, await adapter.subject(tx, id, actor)] as const),
        ),
      );
  const workflowCache = new Map<string, LoadedWorkflow>();
  const loadWorkflow = async (workflowId: string): Promise<LoadedWorkflow> => {
    const cached = workflowCache.get(workflowId);
    if (cached) return cached;
    const loaded = await deps.workflows.load(workflowId, tx);
    workflowCache.set(workflowId, loaded);
    return loaded;
  };

  // Единый батч-кэш справочников определений и стадий на страницу (#1431).
  const sharedGatesCache = createConditionBatchCache();

  for (const id of entityIds) {
    const baseSubject = rawSubjects.get(id);
    if (!baseSubject) continue;
    const subject: EngineSubject = { ...baseSubject, permissions: actor.permissions };
    const workflow = await loadWorkflow(subject.workflowId);
    const gates = await engineGates(
      deps.conditions,
      tx,
      workflow,
      subject,
      id,
      category,
      actor,
      true,
      sharedGatesCache,
    );
    const transitions = transitionOptions(
      workflow,
      subject,
      approverContext(workflow, subject, gates.validatorReason, gates.conditionsPass),
      (stageId) => findStage(workflow, stageId),
      gates,
    );
    const actions = actionOptions(workflow, subject, gates);
    out.set(id, {
      transitions,
      actions,
      pressTransitionIds: subject.pressTransitionIds ?? new Set<string>(),
      ...(subject.activePress ? { activePress: subject.activePress } : {}),
      ...(subject.windowAccess ? { windowAccess: subject.windowAccess } : {}),
      ...(subject.completedPressStageId
        ? { completedPressStageId: subject.completedPressStageId }
        : {}),
    });
  }
  return out;
}
