import type {
  FolderActionDef,
  FolderAvailableAction,
  StepInputDescriptor,
  TransitionBlockReason,
} from '@nodus/contracts';

import {
  folderActionFormPrefill,
  folderActionToTransitionForm,
  folderActionValidatorsDto,
} from './folder-action-helpers.js';

/** Собирает белый список полей патча папки из окна действия (защита от mass-assignment). */
export function pickAllowedFolderActionPatch(
  action: { form: { enabled: boolean; fields: readonly { field: string }[] } },
  submittedCf: Record<string, unknown>,
  extractFieldId: (key: string) => string | null,
): Record<string, unknown> | null {
  if (!action.form.enabled || action.form.fields.length === 0) return null;
  const allowed = new Set(
    action.form.fields
      .map((item) => extractFieldId(item.field))
      .filter((id): id is string => id !== null),
  );
  return Object.fromEntries(
    Object.entries(submittedCf).filter(([fieldId]) => allowed.has(fieldId)),
  );
}

/** Собирает payload события `project.node_action_executed` с опциональными полями обхода. */
export function buildNodeActionExecutedPayload(params: {
  projectId: string;
  node: { id: string; name: string };
  action: { id: string; name: string };
  comment: string | null;
  overrideReason: string | null;
  blockedBy: readonly TransitionBlockReason[];
  override?: boolean;
  createdTaskIds: string[];
  adminBypass?: boolean;
  audience: string[];
}) {
  const overriddenGates =
    params.blockedBy.length > 0 && params.override
      ? params.blockedBy.map((reason) => reason.title ?? reason.kind).slice(0, 10)
      : undefined;
  return {
    projectId: params.projectId,
    nodeId: params.node.id,
    nodeName: params.node.name,
    actionId: params.action.id,
    actionName: params.action.name,
    comment: params.comment,
    ...(params.overrideReason ? { overrideReason: params.overrideReason } : {}),
    ...(overriddenGates ? { overriddenGates } : {}),
    createdTaskIds: params.createdTaskIds,
    ...(params.adminBypass ? { adminBypass: true } : {}),
    audience: params.audience,
  };
}

/** Собирает DTO доступного действия папки (`FolderAvailableAction`) из правил и дескрипторов шагов. */
export function buildFolderAvailableActionDto(params: {
  action: FolderActionDef;
  customFields: Record<string, unknown>;
  stepInputs: StepInputDescriptor[];
  evalResult: { blockedBy: TransitionBlockReason[]; canOverride: boolean };
  adminBypass?: boolean;
}): FolderAvailableAction {
  const { action, customFields, stepInputs, evalResult, adminBypass } = params;
  const form = folderActionToTransitionForm(action);
  const formPrefill = folderActionFormPrefill(action, customFields);
  return {
    id: action.id,
    name: action.name,
    display: action.display,
    ...(action.form.submitLabel ? { submitLabel: action.form.submitLabel } : {}),
    form,
    ...(formPrefill ? { formPrefill } : {}),
    ...(stepInputs.length > 0 ? { stepInputs } : {}),
    blockedBy: evalResult.blockedBy,
    validators: folderActionValidatorsDto(action),
    canOverride: evalResult.canOverride,
    ...(adminBypass ? { adminBypass: true } : {}),
  };
}
