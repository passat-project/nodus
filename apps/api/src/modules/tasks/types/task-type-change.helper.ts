import {
  applyCreationPresets,
  buildCreationLocks,
  effectiveCreationForm,
  ErrorCode,
  fieldLocksOf,
  type CreateTaskBody,
  type CustomFieldValues,
  type ProcessType,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { buildStageFlagIndex } from '../../../core/lists/stage-flag-index.js';
import type {
  CatalogStage,
  ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import type { TaskCreatePolicy } from '../tasks/task-create.policy.js';
import type { TasksRepository } from '../tasks/tasks.repository.js';

type TaskRow = Awaited<ReturnType<TasksRepository['findWithParticipants']>>;

/** Запрещает перевод задачи при смене типа в закрытую или выданную (`resultIssued`) стадию (W3-02). */
export function assertOpenNonIssuedTargetStage(
  target: Pick<CatalogStage, 'id' | 'systemState' | 'resultIssued'>,
  workflowId: string,
  allStages: readonly CatalogStage[],
): void {
  const flags = buildStageFlagIndex(
    allStages.map((s) => ({
      id: s.id,
      workflowId,
      sortOrder: s.sortOrder,
      systemState: s.systemState,
      outcome: s.outcome,
      resultIssued: s.resultIssued ?? false,
    })),
  );
  if (
    target.systemState === 'closed' ||
    target.resultIssued === true ||
    flags.issuedStageIds.has(target.id)
  ) {
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'Target stage must be an open non-issued stage',
      { stageId: target.id, systemState: target.systemState },
      422,
    );
  }
}

/**
 * Применяет форму создания целевого типа при смене типа задачи (W3-02):
 * применяет скрытые пресеты, проверяет обязательные поля через `TaskCreatePolicy`
 * и вычисляет замки полей `buildCreationLocks` целевого типа.
 */
export async function resolveTargetTypePolicyPatch(
  nextType: ProcessType,
  task: TaskRow,
  actorId: string,
  policy?: TaskCreatePolicy,
  tx?: TransactionClient,
): Promise<{
  updateData: Record<string, unknown>;
  nextCustomFields: Record<string, unknown>;
}> {
  const form = effectiveCreationForm(nextType.creationForm, nextType.category);
  const currentCf = ((task.customFields ?? {}) as Record<string, unknown>) ?? {};
  const snapshot: CreateTaskBody = {
    title: task.title,
    ...(task.description !== null ? { description: task.description } : {}),
    priority: task.priority as CreateTaskBody['priority'],
    ...(task.deadline ? { deadline: task.deadline.toISOString() } : {}),
    ...(task.plannedMinutes !== null ? { plannedMinutes: task.plannedMinutes } : {}),
    ...(task.projectId ? { projectId: task.projectId } : {}),
    ...(task.nodeId ? { nodeId: task.nodeId } : {}),
    ...(task.parentId ? { parentId: task.parentId } : {}),
    assigneeId: task.assigneeId,
    coexecutorIds: task.participants.filter((p) => p.role === 'coexecutor').map((p) => p.userId),
    observerIds: task.participants.filter((p) => p.role === 'observer').map((p) => p.userId),
    customFields: { ...(currentCf as CustomFieldValues) },
  };
  const withPresets = policy
    ? await policy.withPresets(nextType, snapshot, form, tx)
    : applyCreationPresets(form, snapshot);
  policy?.assertComplete(nextType, withPresets, form);

  const updateData: Record<string, unknown> = {};
  if ((withPresets.description ?? null) !== (task.description ?? null)) {
    updateData.description = withPresets.description ?? null;
  }
  if (withPresets.priority && withPresets.priority !== task.priority) {
    updateData.priority = withPresets.priority;
  }
  if ((withPresets.plannedMinutes ?? null) !== (task.plannedMinutes ?? null)) {
    updateData.plannedMinutes = withPresets.plannedMinutes ?? null;
  }
  const nextDeadlineIso = withPresets.deadline ?? null;
  if (nextDeadlineIso !== (task.deadline?.toISOString() ?? null)) {
    updateData.deadline = nextDeadlineIso ? new Date(nextDeadlineIso) : null;
  }
  const nextCustomFields: Record<string, unknown> = {
    ...currentCf,
    ...((withPresets.customFields ?? {}) as Record<string, unknown>),
  };
  if (JSON.stringify(nextCustomFields) !== JSON.stringify(currentCf)) {
    updateData.customFields = nextCustomFields;
  }
  const locks = buildCreationLocks(form, actorId, new Date().toISOString());
  if (Object.keys(locks).length > 0) {
    updateData.fieldLocks = locks;
  }
  return { updateData, nextCustomFields };
}

/**
 * Запрещает смену типа для закрытой, выданной (`resultIssued` / `resultIssuedAt`)
 * или имеющей замороженные поля (`readOnlyFields` стадии / `fieldLocks`) задачи (#557).
 */
export async function checkTaskTypeChangeAllowed(
  catalog: Pick<ProcessCatalogReader, 'stagesByIds'>,
  taskId: string,
  task: {
    systemState: string;
    stageId: string;
    resultIssuedAt?: Date | null;
    fieldLocks?: unknown;
  },
  tx?: TransactionClient,
): Promise<void> {
  if (
    task.systemState === 'closed' ||
    task.resultIssuedAt != null ||
    Object.keys(fieldLocksOf(task.fieldLocks)).length > 0
  ) {
    throw new DomainException(
      ErrorCode.TASK_CLOSED_TYPE_CHANGE,
      'Cannot change type of a closed, issued, or field-locked task',
      { taskId },
      409,
    );
  }
  if (typeof catalog.stagesByIds === 'function') {
    const [stage] = await catalog.stagesByIds([task.stageId], tx);
    if (stage?.resultIssued || (stage?.readOnlyFields?.length ?? 0) > 0) {
      throw new DomainException(
        ErrorCode.TASK_CLOSED_TYPE_CHANGE,
        'Cannot change type of an issued or read-only stage task',
        { taskId },
        409,
      );
    }
  }
}
