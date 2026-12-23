import { randomUUID } from 'node:crypto';
import {
  ErrorCode,
  isFinalState,
  type ProcessCategory,
  type TransitionFormInput,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import { DomainException } from '../../../../core/errors/domain-exception.js';
import type {
  WorkflowActor,
  WorkflowFormApplied,
} from '../../../../core/ports/workflow-entity.port.js';
import type { NumberIssue } from '../../../custom-fields/ports/number-issue.port.js';
import type { ProjectSchemeButtonsPort } from '../../../../core/ports/project-scheme-buttons.port.js';
import type { ConditionEvaluator } from '../conditions/evaluator.service.js';
import type { StepRunner } from '../steps/step-runner.service.js';
import type { TransitionRecordsRepository } from './transition-records.repository.js';
import { evaluateValidators, type TransitionDef } from '../transition-rules.js';
import type { LoadedWorkflow, StageRow, WorkflowRepository } from '../workflow.repository.js';
import type { WorkflowEntityRegistry } from './entity-adapter.registry.js';
import { assertGateOverride, engineGates } from './gate-runtime.js';
import { canShow, conditionsWithoutBypass, vacancyReasons } from './transition-availability.js';
import * as exec from './transition-execution-helpers.js';
import { runButtonSteps } from '../steps/run-button-steps.js';
import type { WorkflowEngine } from './workflow-engine.js';

/** Зависимости исполнения действия без смены статуса (#633). */
export interface ActionExecDeps {
  engine: WorkflowEngine;
  adapters: WorkflowEntityRegistry;
  workflows: WorkflowRepository;
  records: TransitionRecordsRepository;
  conditions: ConditionEvaluator;
  steps: StepRunner | undefined;
  numberIssue: NumberIssue | undefined;
  schemeButtons?: ProjectSchemeButtonsPort | null;
  subjectWithPermissions: (
    tx: TransactionClient,
    entityId: string,
    category: ProcessCategory,
    actor: WorkflowActor,
  ) => Promise<
    Awaited<ReturnType<ReturnType<WorkflowEntityRegistry['get']>['subject']>> & {
      permissions: readonly string[];
    }
  >;
  stage: (workflow: LoadedWorkflow, id: string) => StageRow;
}

/** Исполнение действия кнопки без смены статуса в транзакции движка (#633). */
export async function executeWorkflowAction(
  deps: ActionExecDeps,
  tx: TransactionClient,
  entityId: string,
  category: ProcessCategory,
  actor: WorkflowActor,
  actionId: string,
  opts: {
    form?: TransitionFormInput;
    override?: boolean;
    reason?: string;
    confirmEmptyNumberParts?: boolean;
  } = {},
): Promise<{
  actionName: string;
  stageName: string;
  recordId: string;
  fields: WorkflowFormApplied['fields'];
  commentLabel?: string;
  result?: NonNullable<WorkflowFormApplied['result']>;
  overriddenGates?: string[];
  overrideReason?: string;
  adminBypass?: boolean;
}> {
  const adapter = deps.adapters.get(category);
  await adapter.lock(tx, entityId);
  const subject = await deps.subjectWithPermissions(tx, entityId, category, actor);
  await deps.workflows.lockForShare?.(tx, subject.workflowId);
  const workflow = await deps.workflows.load(subject.workflowId, tx);
  const conditionGates = await engineGates(
    deps.conditions,
    tx,
    workflow,
    subject,
    entityId,
    category,
    actor,
    false,
  );
  const currentStage = deps.stage(workflow, subject.stageId);
  const action = workflow.actions.find(
    (a) =>
      a.id === actionId &&
      (a.stageId === null
        ? !isFinalState(currentStage.systemState)
        : a.stageId === subject.stageId),
  );
  if (!action || !canShow(action, subject, conditionGates.conditionsPass)) {
    throw new DomainException(ErrorCode.WORKFLOW_TRANSITION_NOT_ALLOWED, 'Action not allowed');
  }
  const asTransition = action as unknown as TransitionDef;
  let extraAllowedStepIds: Set<string> | undefined;
  if (
    deps.schemeButtons &&
    (category === 'task' || category === 'project') &&
    opts.form?.steps &&
    Object.keys(opts.form.steps).length > 0
  ) {
    const inputs = await deps.schemeButtons.inputsForButton(
      tx,
      category === 'task'
        ? { kind: 'task_action', taskId: entityId, actionId }
        : { kind: 'project_action', projectId: entityId, actionId },
      actor,
    );
    extraAllowedStepIds = new Set(inputs.map((item) => item.stepId));
  }
  exec.assertFormAllowed(asTransition, opts.form, false, extraAllowedStepIds);
  const applied = await exec.applyWindowForm(
    adapter,
    tx,
    entityId,
    actor,
    asTransition,
    opts.form,
    subject.facts,
  );
  // Перечитываем субъект только если окно реально внесло изменения (#1440).
  const subjectAfter = exec.hasApplied(applied)
    ? await deps.subjectWithPermissions(tx, entityId, category, actor)
    : subject;
  // Данные проверок читаются после окна, но субъект прав обхода — до-оконный `subject`.
  const liveGates = await engineGates(
    deps.conditions,
    tx,
    workflow,
    subject,
    entityId,
    category,
    actor,
    true,
  );
  // Вакансия решающего проверяется на действиях так же, как на переходах (#1440).
  const gateReasons = [
    ...evaluateValidators(action.rules, subjectAfter.facts, liveGates.validatorReason),
    ...vacancyReasons(action, subject),
  ];
  if (gateReasons.length > 0) {
    assertGateOverride(gateReasons, subject, actor.id, liveGates, action.rules.validators, opts);
  }
  if (action.form.enabled && action.form.locks?.length) {
    await adapter.applyLocks?.(tx, entityId, actor.id, action.form.locks, {
      transitionId: action.id,
      transitionName: action.name,
    });
  }
  if (deps.numberIssue) {
    await exec.issueButtonNumbers(
      tx,
      deps.numberIssue,
      adapter,
      entityId,
      asTransition,
      { confirmEmptyNumberParts: opts.confirmEmptyNumberParts },
      actor,
    );
  }
  const recordId = randomUUID();
  await deps.records.insert(tx, {
    id: recordId,
    entityKind: category,
    entityId,
    transitionId: null,
    actionId: action.id,
    fromStageId: subject.stageId,
    toStageId: subject.stageId,
    actorId: actor.id,
    rule: null,
    recordKind: 'action',
    participantId: null,
    comment: opts.form?.comment ?? null,
    resultId: applied.result?.resultId ?? null,
    fields: applied.fields,
    timeEntryId: applied.timeEntryId,
  });
  if (deps.steps) {
    await runButtonSteps(
      deps.steps,
      deps.engine,
      tx,
      entityId,
      category,
      actor,
      action.rules.steps,
      { kind: 'button', buttonKind: 'action', id: action.id, name: action.name },
      0,
      opts.form?.steps,
      undefined,
      opts.form?.projectComposition,
    );
  }
  const adminBypass =
    subject.bypassConditions &&
    !conditionsWithoutBypass(action.rules, subject, conditionGates.conditionsPass);
  return {
    actionName: action.name,
    stageName: deps.stage(workflow, subject.stageId).name,
    recordId,
    fields: applied.fields,
    ...(exec.commentLabelOf(asTransition)
      ? { commentLabel: exec.commentLabelOf(asTransition) }
      : {}),
    ...(applied.result ? { result: applied.result } : {}),
    ...(gateReasons.length > 0
      ? {
          overriddenGates: gateReasons.map((r) => r.kind),
          ...(opts.reason?.trim() ? { overrideReason: opts.reason.trim() } : {}),
        }
      : {}),
    ...(adminBypass ? { adminBypass: true } : {}),
  };
}
