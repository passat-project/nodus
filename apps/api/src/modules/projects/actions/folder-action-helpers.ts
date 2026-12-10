import {
  ErrorCode,
  Permission,
  customFieldIdOfKey,
  isCustomFieldValueFilled,
  type AuthUser,
  type CustomFieldValue,
  type ExecuteFolderActionBody,
  type FolderActionDecider,
  type FolderActionDef,
  type ProjectRole,
  type TransitionBlockReason,
  type TransitionForm,
  type TransitionFormSection,
  type WorkflowValidatorDto,
} from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { interactiveWorkflowStepIds } from '../../../core/ports/workflow-step-target.port.js';

/**
 * Чистые помощники движка действий типа папки (#865, ADR-0042):
 * - проверка решающих (`deciders`) + админ-обход (`project.manage`);
 * - конвертация окна действия папки в стандартный `TransitionForm` для `TransitionWindow`;
 * - очистка `validators` от `override` (чтобы не светить `extraUserIds`).
 */

export interface FolderDeciderContext {
  user: AuthUser;
  projectRoles: ReadonlySet<ProjectRole>;
  portalRoleIds: ReadonlySet<string>;
  nodeCustomFields: Readonly<Record<string, unknown>>;
}

/** Проверяет, имеет ли пользователь право нажать действие папки.
 *  Возвращает `{ allowed, adminBypass }`: если `deciders` заданы и пользователь
 *  не подходит под них, обладатель `project.manage` всё равно может нажать —
 *  но с пометкой `adminBypass: true` в истории проекта (ADR-0042 / #865). */
export function checkFolderActionDeciders(
  deciders: readonly FolderActionDecider[],
  ctx: FolderDeciderContext,
): { allowed: boolean; adminBypass: boolean } {
  const isAdmin = ctx.user.permissions.includes(Permission.PROJECT_MANAGE);
  const isProjectLead = ctx.projectRoles.has('manager') || ctx.projectRoles.has('assistant');

  if (deciders.length === 0) {
    if (isProjectLead || isAdmin) return { allowed: true, adminBypass: !isProjectLead && isAdmin };
    return { allowed: false, adminBypass: false };
  }

  for (const rule of deciders) {
    if (matchesOneDecider(rule, ctx)) {
      return { allowed: true, adminBypass: false };
    }
  }

  if (isAdmin) return { allowed: true, adminBypass: true };
  return { allowed: false, adminBypass: false };
}

function matchesOneDecider(rule: FolderActionDecider, ctx: FolderDeciderContext): boolean {
  switch (rule.kind) {
    case 'project_viewers':
      return true;
    case 'project_role':
      return ctx.projectRoles.has(rule.role);
    case 'portal_role':
      return ctx.portalRoleIds.has(rule.roleId);
    case 'permission':
      return ctx.user.permissions.includes(rule.permission);
    case 'employees':
      return rule.userIds.includes(ctx.user.id);
    case 'field': {
      const fieldId = customFieldIdOfKey(rule.field);
      if (!fieldId) return false;
      const raw = ctx.nodeCustomFields[fieldId];
      if (typeof raw === 'string') return raw === ctx.user.id;
      if (Array.isArray(raw)) return raw.includes(ctx.user.id);
      return false;
    }
  }
}

/** Переводит окно действия папки (`fields` + `comment`) в `TransitionForm` для `TransitionWindow`. */
export function folderActionToTransitionForm(action: FolderActionDef): TransitionForm | null {
  if (!action.form.enabled) return null;
  const sections: TransitionFormSection[] = [];
  if (action.form.fields.length > 0) {
    sections.push({
      kind: 'fields',
      fields: action.form.fields.map((item) => item.field),
    });
  }
  if (action.form.comment !== 'hidden') {
    sections.push({
      kind: 'comment',
      required: action.form.comment === 'required',
      ...(action.form.commentLabel ? { label: action.form.commentLabel.slice(0, 60) } : {}),
    });
  }
  if (sections.length === 0) return null;
  return {
    enabled: true,
    ...(action.form.title ? { title: action.form.title.slice(0, 60) } : {}),
    sections,
  };
}

/** Снимает `override` с валидаторов и добавляет `fields_required` из окна. */
export function folderActionValidatorsDto(action: FolderActionDef): WorkflowValidatorDto[] {
  const result: WorkflowValidatorDto[] = action.rules.validators.map((v) =>
    v.kind === 'records'
      ? { kind: 'records', title: v.title, query: v.query }
      : { kind: 'formula', title: v.title, formula: v.formula },
  );
  if (action.form.enabled) {
    const required = action.form.fields.filter((f) => f.required).map((f) => f.field);
    if (required.length > 0) {
      result.push({ kind: 'fields_required', fields: required });
    }
  }
  return result;
}

/** Предзаполнение полей окна из текущих атрибутов папки. */
export function folderActionFormPrefill(
  action: FolderActionDef,
  nodeCustomFields: Readonly<Record<string, unknown>>,
): Record<string, CustomFieldValue> | undefined {
  if (!action.form.enabled || action.form.fields.length === 0) return undefined;
  const prefill: Record<string, CustomFieldValue> = {};
  for (const item of action.form.fields) {
    const fieldId = customFieldIdOfKey(item.field);
    if (!fieldId) continue;
    const raw = nodeCustomFields[fieldId];
    if (raw !== undefined && raw !== null) {
      prefill[item.field] = raw as CustomFieldValue;
    }
  }
  return Object.keys(prefill).length > 0 ? prefill : undefined;
}

/** Проверяет обязательные поля и комментарий окна действия папки. */
export function missingFolderActionFormItems(
  action: FolderActionDef,
  submittedCustomFields: Readonly<Record<string, unknown>>,
  currentCustomFields: Readonly<Record<string, unknown>>,
  comment: string | undefined,
): string[] {
  if (!action.form.enabled) return [];
  const missing: string[] = [];
  if (action.form.comment === 'required' && !comment?.trim()) {
    missing.push('comment');
  }
  for (const item of action.form.fields) {
    if (!item.required) continue;
    const fieldId = customFieldIdOfKey(item.field);
    if (!fieldId) continue;
    const effective =
      fieldId in submittedCustomFields
        ? submittedCustomFields[fieldId]
        : currentCustomFields[fieldId];
    if (!isCustomFieldValueFilled(effective)) {
      missing.push(item.field);
    }
  }
  return missing;
}

/** Проверяет, что `form.steps` содержит только ключи интерактивных шагов действия или связей схемы (иначе 422, #1109). */
export function assertFolderActionStepsAllowed(
  actionId: string,
  action: FolderActionDef,
  steps: Record<string, unknown> | undefined,
  extraAllowedStepIds?: readonly string[],
): void {
  if (!steps) return;
  const allowed = interactiveWorkflowStepIds(action.rules.steps);
  if (extraAllowedStepIds) {
    for (const id of extraAllowedStepIds) allowed.add(id);
  }
  const unexpected = Object.keys(steps)
    .filter((stepId) => !allowed.has(stepId))
    .map((stepId) => `steps.${stepId}`);
  if (unexpected.length > 0) {
    throw new DomainException(
      ErrorCode.WORKFLOW_TRANSITION_FORM_INVALID,
      'Folder action window input has unexpected step keys',
      { actionId, missing: [], unexpected },
      422,
    );
  }
}

/** Проверка обхода заблокированных валидаторов при выполнении действия папки (#865). */
export function assertFolderActionGatePassed(
  actionId: string,
  evalResult: {
    blockedBy: readonly TransitionBlockReason[];
    canOverride: boolean;
    overrideForbidden: boolean;
  },
  body: ExecuteFolderActionBody,
): void {
  if (evalResult.blockedBy.length === 0) return;
  if (!body.override) {
    throw new DomainException(
      ErrorCode.WORKFLOW_TRANSITION_BLOCKED,
      'Folder action is blocked by validators',
      { reasons: evalResult.blockedBy },
      409,
    );
  }
  if (evalResult.overrideForbidden) {
    throw new DomainException(
      ErrorCode.WORKFLOW_GATE_OVERRIDE_FORBIDDEN,
      'Override is forbidden for this validator',
      { actionId },
      403,
    );
  }
  if (!evalResult.canOverride || !body.reason?.trim()) {
    throw new DomainException(
      ErrorCode.WORKFLOW_OVERRIDE_REASON_REQUIRED,
      'Override reason or permission required',
      { actionId },
      422,
    );
  }
}

/** Преобразование JSON-значения в плоскую карту ключ→значение. */
export function asJsonRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Собрать проектные роли пользователя по руководителю и строкам участников. */
export function collectProjectRoles(
  managerId: string | null | undefined,
  rows: readonly { userId: string; source: string }[],
  userId: string,
): Set<ProjectRole> {
  const roles = new Set<ProjectRole>();
  if (managerId === userId) roles.add('manager');
  for (const row of rows) {
    if (row.userId !== userId) continue;
    if (row.source === 'manager') roles.add('manager');
    else if (row.source === 'assistant') roles.add('assistant');
    else if (row.source === 'observer') roles.add('observer');
    else roles.add('participant');
  }
  return roles;
}

/** Проверка доступа к секретному и неархивному проекту под блокировкой. */
export function assertFolderActionProjectActive(
  lockedProject: { id: string; visibility: string; archivedAt: Date | null; status: string },
  projectRoles: ReadonlySet<ProjectRole>,
  user: AuthUser,
): void {
  if (lockedProject.visibility === 'secret' && projectRoles.size === 0) {
    if (!user.permissions.includes(Permission.PROJECT_VIEW_SECRET)) {
      throw DomainException.notFound('Project not found');
    }
    throw DomainException.forbidden('Only secret project members can run folder actions');
  }
  if (Boolean(lockedProject.archivedAt) || lockedProject.status === 'archived') {
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'Project is archived',
      { projectId: lockedProject.id },
      422,
    );
  }
}
