import {
  effectiveCreationForm,
  isPreOpenBranchCondition,
  type CreateTaskBody,
  type CreationForm,
  type ProcessType,
  type WorkflowStartBranch,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { buildStageFlagIndex } from '../../../core/lists/stage-flag-index.js';
import {
  NIL_SYNTHETIC_HOST_ID,
  selectMatchingStartBranch,
} from '../../../core/workflows/start-branch-select.js';
import type { FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
import type { CatalogStage } from '../../workflows/ports/process-catalog-reader.port.js';
import type { CreateStageRequest } from './task-create.stage.js';
import { assertInitialStageReadOnlyFields } from './task-field-locks.guard.js';

/** Чистые хелперы выбора ветки старта маршрута и стартовой стадии при создании задачи (#1808). */

/** Результат Фазы A выбора ветки старта до применения пресетов формы. */
export interface PreOpenBranchResolution {
  preBranch: WorkflowStartBranch | null;
  activeForm: CreationForm;
}

/** Фаза A (#1808 Р8): вычисляет pre-open ветки старта и определяет активную форму создания. */
export async function resolvePreOpenStartBranch(params: {
  type: ProcessType;
  actor: ProjectActor;
  preProjectId: string | null;
  parentId: string | null;
  preNodeId: string | null;
  formulas: Pick<FormulaCells, 'evaluateBatch'>;
  logger?: { warn: (obj: Record<string, unknown>, msg: string) => void };
}): Promise<PreOpenBranchResolution> {
  const { type, actor, preProjectId, parentId, preNodeId, formulas, logger } = params;
  const preOpenBranches = (type.startBranches ?? []).filter((branch) =>
    isPreOpenBranchCondition(branch.condition),
  );
  let preBranch: WorkflowStartBranch | null = null;
  if (preOpenBranches.length > 0 && formulas.evaluateBatch) {
    const outcomes = await formulas.evaluateBatch(
      'task',
      NIL_SYNTHETIC_HOST_ID,
      preOpenBranches.map((branch) => branch.condition),
      {
        actor,
        trustHost: false,
        hostData: {
          kind: 'task',
          id: NIL_SYNTHETIC_HOST_ID,
          values: {},
          system: { creator: actor.id, assignee: actor.id },
          projectId: preProjectId,
          parentId,
          nodeId: preNodeId,
          placeId: type.id,
          confidential: false,
        },
      },
    );
    preBranch = selectMatchingStartBranch(preOpenBranches, outcomes, {
      workflowId: type.workflowId,
      logger,
    });
  }
  const activeForm =
    preBranch?.formMode === 'custom' && preBranch.form
      ? preBranch.form
      : effectiveCreationForm(type.creationForm, type.category);
  return { preBranch, activeForm };
}

/** Результат Фазы B выбора ветки старта и итоговой стартовой стадии. */
export interface PhaseBStartBranchResolution {
  startStage: CatalogStage;
  targetIsInitial: boolean;
  requested: CreateStageRequest | null;
  creationBranchId: string | null;
  completedAt: Date | null;
  resultIssuedAt: Date | null;
}

/** Фаза B (#1808 Р8): вычисляет ветки с `self`-условиями, выбирает стартовую стадию и проверяет замки. */
export async function resolvePhaseBStartBranch(params: {
  tx: TransactionClient;
  type: ProcessType;
  body: CreateTaskBody;
  rawInput?: CreateTaskBody;
  activeForm: CreationForm;
  customFields: Record<string, unknown>;
  authorId: string;
  assigneeId: string;
  preBranch: WorkflowStartBranch | null;
  workflowStages?: readonly CatalogStage[];
  initial: CatalogStage;
  requested: CreateStageRequest | null;
  targetIsInitial: boolean;
  assertProjectVisible: boolean;
  confidential?: boolean;
  branchActor?: ProjectActor;
  formulas?: Pick<FormulaCells, 'evaluateBatch'>;
  logger?: { warn: (obj: Record<string, unknown>, msg: string) => void };
}): Promise<PhaseBStartBranchResolution> {
  const {
    tx,
    type,
    body,
    rawInput,
    activeForm,
    customFields,
    authorId,
    assigneeId,
    preBranch,
    workflowStages,
    initial,
    assertProjectVisible,
    confidential,
    branchActor,
    formulas,
    logger,
  } = params;
  const now = new Date();
  const startBranches = type.startBranches ?? [];
  const hasSelfBranches = startBranches.some(
    (branch) => !isPreOpenBranchCondition(branch.condition),
  );
  let finalBranch: WorkflowStartBranch | null = preBranch;
  if (hasSelfBranches && formulas?.evaluateBatch) {
    const outcomes = await formulas.evaluateBatch(
      'task',
      NIL_SYNTHETIC_HOST_ID,
      startBranches.map((branch) => branch.condition),
      {
        actor: branchActor,
        trustHost: true,
        tx,
        hostData: {
          kind: 'task',
          id: NIL_SYNTHETIC_HOST_ID,
          values: customFields as never,
          system: {
            title: body.title,
            number: null,
            deadline: body.deadline ?? null,
            createdAt: now.toISOString(),
            stage: null,
            assignee: assigneeId,
            creator: authorId,
          },
          projectId: body.projectId ?? null,
          parentId: body.parentId ?? null,
          nodeId: body.nodeId ?? null,
          placeId: type.id,
          confidential: Boolean(confidential),
        },
      },
    );
    finalBranch = selectMatchingStartBranch(startBranches, outcomes, {
      workflowId: type.workflowId,
      logger,
    });
  }
  const matchedStage = finalBranch
    ? (workflowStages?.find((stage) => stage.id === finalBranch.toStageId) ?? null)
    : null;
  const startStage = matchedStage ?? initial;
  // Условная ветка имеет приоритет над `body.stageId` (например, с колонки канбана, #1808 Р8).
  const targetIsInitial = matchedStage ? true : params.targetIsInitial;
  const requested = matchedStage ? null : params.requested;
  // В пользовательской двери проверяем `readOnlyFields` именно выбранного стартового статуса (#1808 Р8).
  if (assertProjectVisible) {
    assertInitialStageReadOnlyFields(startStage.readOnlyFields, rawInput ?? body, activeForm);
  }
  // Пиннинг ветки (#1808 Р6): если форма была `custom` от `preBranch`, закрепляем её,
  // чтобы последующие `PATCH` держали правила той же формы.
  const creationBranchId =
    preBranch?.formMode === 'custom' ? preBranch.id : (finalBranch?.id ?? null);
  const { completedAt, resultIssuedAt } = resolveStartStageTimestamps(
    startStage,
    type.workflowId,
    workflowStages,
    now,
  );
  return {
    startStage,
    targetIsInitial,
    requested,
    creationBranchId,
    completedAt,
    resultIssuedAt,
  };
}

/** Вычисляет `completedAt` и `resultIssuedAt` для стартовой стадии создания задачи
 *  по канону «результат выдан» (#557, #635, #1808). Используется в Фазе B и при
 *  пересчёте после `FOR SHARE` fallback в `createTaskInTx`. */
export function resolveStartStageTimestamps(
  stage: CatalogStage,
  workflowId: string,
  workflowStages: readonly CatalogStage[] | undefined,
  now: Date,
): { completedAt: Date | null; resultIssuedAt: Date | null } {
  const completedAt = stage.systemState === 'closed' ? now : null;
  // Гарантируем присутствие самой `stage` в наборе стадий (например, при fallback
  // на новую начальную стадию, отсутствующую в до-локовом снимке `workflowStages`).
  const stagesWithTarget = workflowStages?.length
    ? workflowStages.some((item) => item.id === stage.id)
      ? workflowStages
      : [...workflowStages, stage]
    : [stage];
  const stageFlags = stagesWithTarget.map((item) => ({
    id: item.id,
    workflowId,
    sortOrder: item.sortOrder,
    systemState: item.systemState,
    outcome: item.outcome,
    resultIssued: Boolean(item.resultIssued),
  }));
  const resultIssuedAt = buildStageFlagIndex(stageFlags).issuedStageIds.has(stage.id) ? now : null;
  return { completedAt, resultIssuedAt };
}
