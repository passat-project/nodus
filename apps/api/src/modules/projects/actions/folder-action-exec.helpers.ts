import type {
  AuthUser,
  FolderActionDef,
  FolderAvailableAction,
  ProjectRole,
} from '@nodus/contracts';
import { ErrorCode } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { ProjectSchemeButtonsPort } from '../../../core/ports/project-scheme-buttons.port.js';
import type { FolderWorkflowBridge } from '../../workflows/ports/folder-workflow-bridge.port.js';
import { buildFolderAvailableActionDto } from './folder-action-dto.helpers.js';
import {
  assertFolderActionStepsAllowed,
  checkFolderActionDeciders,
  missingFolderActionFormItems,
} from './folder-action-helpers.js';

/** Проверяет условия показа действия папки (с поддержкой fallback на общий `evaluateActionRules`). */
export async function evaluateFolderActionConditions(
  workflowBridge: FolderWorkflowBridge,
  tx: TransactionClient,
  nodeId: string,
  user: AuthUser,
  projectRoles: ReadonlySet<ProjectRole>,
  canOverrideGates: boolean,
  conditions: FolderActionDef['rules']['conditions'],
): Promise<boolean> {
  if (typeof workflowBridge.evaluateActionConditions === 'function') {
    return workflowBridge.evaluateActionConditions(tx, nodeId, user, conditions);
  }
  const res = await workflowBridge.evaluateActionRules(
    tx,
    nodeId,
    user,
    projectRoles,
    canOverrideGates,
    { conditions, validators: [] },
  );
  return res.visible;
}

/** Оценивает валидаторы действия папки после записи полей формы в транзакции. */
export function evaluateFolderActionValidators(
  workflowBridge: FolderWorkflowBridge,
  tx: TransactionClient,
  nodeId: string,
  user: AuthUser,
  projectRoles: ReadonlySet<ProjectRole>,
  canOverrideGates: boolean,
  validators: FolderActionDef['rules']['validators'],
) {
  if (typeof workflowBridge.evaluateActionValidators === 'function') {
    return workflowBridge.evaluateActionValidators(
      tx,
      nodeId,
      user,
      projectRoles,
      canOverrideGates,
      validators,
    );
  }
  return workflowBridge.evaluateActionRules(tx, nodeId, user, projectRoles, canOverrideGates, {
    conditions: [],
    validators,
  });
}

/** Проверяет обязательные поля окна, комментарий и допустимые интерактивные шаги формы действия. */
export async function validateFolderActionFormInput(params: {
  tx: TransactionClient;
  projectId: string;
  nodeId: string;
  action: FolderActionDef;
  submittedCf: Record<string, unknown>;
  currentCustomFields: Record<string, unknown>;
  comment: string | null;
  steps?: Record<string, unknown>;
  user: AuthUser;
  schemeButtons?: ProjectSchemeButtonsPort;
}): Promise<void> {
  const {
    tx,
    projectId,
    nodeId,
    action,
    submittedCf,
    currentCustomFields,
    comment,
    steps,
    user,
    schemeButtons,
  } = params;
  const missing = missingFolderActionFormItems(
    action,
    submittedCf,
    currentCustomFields,
    comment ?? undefined,
  );
  if (missing.length > 0) {
    throw new DomainException(
      ErrorCode.WORKFLOW_TRANSITION_FORM_INVALID,
      'Required folder action window fields are missing',
      { actionId: action.id, missing },
      422,
    );
  }
  const extraSchemeStepIds =
    schemeButtons && steps
      ? (
          await schemeButtons.inputsForButton(
            tx,
            { kind: 'folder_action', projectId, nodeId, actionId: action.id },
            user,
          )
        ).map((item) => item.stepId)
      : undefined;
  assertFolderActionStepsAllowed(action.id, action, steps, extraSchemeStepIds);
}

/** Собирает отфильтрованный и отсортированный список доступных действий конкретной папки. */
export async function collectAvailableFolderActions(params: {
  tx: TransactionClient;
  projectId: string;
  nodeId: string;
  user: AuthUser;
  actions: readonly FolderActionDef[];
  projectRoles: ReadonlySet<ProjectRole>;
  portalRoleIds: ReadonlySet<string>;
  customFields: Record<string, unknown>;
  canOverrideGates: boolean;
  workflowBridge: FolderWorkflowBridge;
  schemeButtons?: ProjectSchemeButtonsPort;
}): Promise<FolderAvailableAction[]> {
  const {
    tx,
    projectId,
    nodeId,
    user,
    actions,
    projectRoles,
    portalRoleIds,
    customFields,
    canOverrideGates,
    workflowBridge,
    schemeButtons,
  } = params;
  const sorted = [...actions].sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));
  const result: FolderAvailableAction[] = [];
  for (const action of sorted) {
    const decision = checkFolderActionDeciders(action.rules.deciders, {
      user,
      projectRoles,
      portalRoleIds,
      nodeCustomFields: customFields,
    });
    if (!decision.allowed) continue;

    const evalResult = await workflowBridge.evaluateActionRules(
      tx,
      nodeId,
      user,
      projectRoles,
      canOverrideGates,
      { conditions: action.rules.conditions, validators: action.rules.validators },
    );
    if (!evalResult.visible) continue;

    const [stepInputs, schemeInputs] = await Promise.all([
      workflowBridge.stepInputsForNode(tx, nodeId, user, action.rules.steps),
      schemeButtons
        ? schemeButtons.inputsForButton(
            tx,
            { kind: 'folder_action', projectId, nodeId, actionId: action.id },
            user,
          )
        : Promise.resolve([]),
    ]);
    result.push(
      buildFolderAvailableActionDto({
        action,
        customFields,
        stepInputs: [...stepInputs, ...schemeInputs],
        evalResult,
        adminBypass: decision.adminBypass,
      }),
    );
  }
  return result;
}
