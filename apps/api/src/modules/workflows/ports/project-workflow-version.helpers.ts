import { ErrorCode, type WorkflowDetail } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { documentOf } from '../workflow/editor/document-of.js';
import type { WorkflowRepository } from '../workflow/workflow.repository.js';

/** Читает полный `WorkflowDetail` экземплярного маршрута проекта (#38 п.15). */
export async function readProjectInstanceWorkflow(
  workflows: WorkflowRepository,
  workflowId: string,
  maskOverride: boolean,
  tx?: TransactionClient,
): Promise<WorkflowDetail | null> {
  const [meta, loaded] = await Promise.all([
    workflows.findMeta(workflowId, tx),
    workflows.load(workflowId, tx),
  ]);
  if (!meta) return null;
  const doc = documentOf(loaded, meta.layout, undefined, { maskOverride }, meta.rules);
  return {
    id: workflowId,
    typeIds: [],
    version: meta.version,
    publishedAt: meta.publishedAt?.toISOString() ?? null,
    publishedBy: null,
    document: doc,
    stageEntityCounts: {},
  };
}

/**
 * Пройденные статусы идущего проекта (#38 п.15): все `fromStageId` из `transition_records`
 * данного проекта, кроме текущего статуса (в котором проект стоит сейчас).
 */
export async function passedStageIdsOfProject(
  tx: TransactionClient,
  projectId: string,
  currentStageId: string,
): Promise<string[]> {
  const rows = await tx.transitionRecord.findMany({
    where: { entityKind: 'project', entityId: projectId },
    select: { fromStageId: true },
  });
  const set = new Set<string>();
  for (const row of rows) {
    if (row.fromStageId && row.fromStageId !== currentStageId) {
      set.add(row.fromStageId);
    }
  }
  return [...set];
}

/**
 * Проверяет `baseVersion` под `FOR UPDATE` на экземплярном `Workflow` проекта
 * и инкрементирует `version` при сохранении схемы/дерева без `body.workflow`.
 */
export async function bumpProjectInstanceWorkflowVersion(
  tx: TransactionClient,
  workflows: WorkflowRepository,
  workflowId: string,
  projectId: string,
  baseVersion?: number,
): Promise<number> {
  await workflows.lockForUpdate(tx, workflowId);
  const meta = await workflows.findMeta(workflowId, tx);
  if (!meta) throw DomainException.notFound('Project workflow not found');
  if (meta.kind !== 'project' || meta.ownerId !== projectId) {
    throw new DomainException(
      ErrorCode.PROJECT_SCHEME_PASSED_LOCKED,
      'Project workflow does not belong to this project',
      { projectId, workflowId },
      409,
    );
  }
  if (baseVersion !== undefined && meta.version !== baseVersion) {
    throw new DomainException(
      ErrorCode.WORKFLOW_VERSION_CONFLICT,
      'Project scheme version conflict',
      { expected: baseVersion, actual: meta.version },
      409,
    );
  }
  const nextVersion = meta.version + 1;
  await tx.workflow.update({ where: { id: workflowId }, data: { version: nextVersion } });
  return nextVersion;
}
