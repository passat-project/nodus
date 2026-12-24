import { Injectable } from '@nestjs/common';
import {
  ErrorCode,
  type ConditionPredicate,
  type FolderActionCondition,
  type FolderActionValidator,
  type ProjectRole,
  type StepInputDescriptor,
  type TransitionBlockReason,
  type TransitionFormInput,
  type WorkflowStep,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { WorkflowActor } from '../../../core/ports/workflow-entity.port.js';
import { predicatePasses } from '../workflow/conditions/condition-logic.js';
import { ConditionEvaluator } from '../workflow/conditions/evaluator.service.js';
import { overrideAllowed } from '../workflow/conditions/override-policy.js';
import { StepInputs } from '../workflow/steps/step-inputs.service.js';
import { StepRunner } from '../workflow/steps/step-runner.service.js';
import type {
  FolderActionEvalResult,
  FolderFieldDefs,
  FolderPredicateRow,
  FolderStageIndex,
  FolderWorkflowBridge,
} from './folder-workflow-bridge.port.js';

/**
 * Реализация моста `FOLDER_WORKFLOW_BRIDGE` (#865): связывает модуль проектов
 * с общим вычислителем условий (#635), окнами шагов (#436) и исполнителем
 * шагов (#634) без нарушения границ модулей (I3/I6).
 */
@Injectable()
export class FolderWorkflowBridgeProvider implements FolderWorkflowBridge {
  constructor(
    private readonly conditions: ConditionEvaluator,
    private readonly stepInputs: StepInputs,
    private readonly stepRunner: StepRunner,
  ) {}

  predicatePasses(
    row: FolderPredicateRow,
    predicate: ConditionPredicate,
    stageIndex: FolderStageIndex,
    defs: FolderFieldDefs,
  ): boolean {
    return predicatePasses(row, predicate, stageIndex, defs);
  }

  async evaluateActionConditions(
    tx: TransactionClient,
    nodeId: string,
    actor: WorkflowActor,
    conditions: readonly FolderActionCondition[],
  ): Promise<boolean> {
    if (conditions.length === 0) return true;
    const runtime = await this.conditions.runtime(tx, { kind: 'node', id: nodeId }, actor, {
      trustHost: true,
    });
    for (const condition of conditions) {
      if (!(await runtime.conditionPasses(condition))) return false;
    }
    return true;
  }

  async evaluateActionValidators(
    tx: TransactionClient,
    nodeId: string,
    actor: WorkflowActor,
    projectRoles: ReadonlySet<ProjectRole>,
    canOverrideGates: boolean,
    validators: readonly FolderActionValidator[],
  ): Promise<Omit<FolderActionEvalResult, 'visible'>> {
    if (validators.length === 0) {
      return { blockedBy: [], canOverride: false, overrideForbidden: false };
    }
    const runtime = await this.conditions.runtime(tx, { kind: 'node', id: nodeId }, actor, {
      trustHost: true,
    });
    const blockedBy: TransitionBlockReason[] = [];
    const failedValidators: FolderActionValidator[] = [];
    for (const validator of validators) {
      const reason = await runtime.validatorReason(validator);
      if (reason) {
        blockedBy.push(reason);
        failedValidators.push(validator);
      }
    }
    if (blockedBy.length === 0) {
      return { blockedBy: [], canOverride: false, overrideForbidden: false };
    }
    const decision = overrideAllowed(
      blockedBy,
      failedValidators,
      { canOverrideGates, projectRoles },
      actor.id,
    );
    return {
      blockedBy,
      canOverride: decision.allowed,
      overrideForbidden: decision.forbidden,
    };
  }

  async evaluateActionRules(
    tx: TransactionClient,
    nodeId: string,
    actor: WorkflowActor,
    projectRoles: ReadonlySet<ProjectRole>,
    canOverrideGates: boolean,
    rules: {
      conditions: readonly FolderActionCondition[];
      validators: readonly FolderActionValidator[];
    },
  ): Promise<FolderActionEvalResult> {
    const runtime = await this.conditions.runtime(tx, { kind: 'node', id: nodeId }, actor, {
      trustHost: true,
    });

    // Условия показа работают по логике «И» для условий данных папки:
    // все заданные условия должны выполниться, чтобы действие было видно.
    for (const condition of rules.conditions) {
      const ok = await runtime.conditionPasses(condition);
      if (!ok) {
        return { visible: false, blockedBy: [], canOverride: false, overrideForbidden: false };
      }
    }

    const blockedBy: TransitionBlockReason[] = [];
    const failedValidators: FolderActionValidator[] = [];
    for (const validator of rules.validators) {
      const reason = await runtime.validatorReason(validator);
      if (reason) {
        blockedBy.push(reason);
        failedValidators.push(validator);
      }
    }

    if (blockedBy.length === 0) {
      return { visible: true, blockedBy: [], canOverride: false, overrideForbidden: false };
    }

    const decision = overrideAllowed(
      blockedBy,
      failedValidators,
      { canOverrideGates, projectRoles },
      actor.id,
    );
    return {
      visible: true,
      blockedBy,
      canOverride: decision.allowed,
      overrideForbidden: decision.forbidden,
    };
  }

  stepInputsForNode(
    tx: TransactionClient,
    nodeId: string,
    actor: WorkflowActor,
    steps: readonly WorkflowStep[],
  ): Promise<StepInputDescriptor[]> {
    return this.stepInputs.inputsForHost(tx, { kind: 'node', id: nodeId }, actor, steps);
  }

  async runNodeActionSteps(
    tx: TransactionClient,
    nodeId: string,
    actor: WorkflowActor,
    owner: { id: string; name: string },
    steps: readonly WorkflowStep[],
    inputs?: TransitionFormInput['steps'],
  ): Promise<{ createdTaskIds: string[] }> {
    if (steps.length === 0) return { createdTaskIds: [] };
    const report = await this.stepRunner.run(tx, steps, {
      host: { kind: 'node', id: nodeId },
      actor,
      trustHost: true,
      owner: { kind: 'button', buttonKind: 'action', id: owner.id, name: owner.name },
      depth: 1,
      ...(inputs ? { inputs } : {}),
      transition: async () => {
        throw new DomainException(
          ErrorCode.VALIDATION_FAILED,
          'Transition step is not allowed in folder actions',
          undefined,
          422,
        );
      },
    });
    const createdTaskIds = report
      .filter((entry) => entry.kind === 'create_tasks')
      .flatMap((entry) =>
        entry.records.filter((record) => record.kind === 'task').map((record) => record.id),
      );
    return { createdTaskIds };
  }
}
