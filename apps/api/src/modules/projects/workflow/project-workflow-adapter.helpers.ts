import {
  ErrorCode,
  PROJECT_EVENTS,
  SYSTEM_FIELD_IDS,
  projectSchemeOf,
  type CustomFieldValue,
  type CustomFieldValues,
  type ProjectRole,
  type TransitionFormInput,
} from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type {
  WorkflowActor,
  WorkflowFormApplied,
} from '../../../core/ports/workflow-entity.port.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import type { FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import { projectAudience } from '../project-audience.js';
import type { ProjectFormulaRecalcService } from '../project-formula-recalc.service.js';
import type { ProjectParticipantsRepository } from '../project-participants.repository.js';
import { eventValue } from '../project-structure.values.js';
import type { ProjectFieldsPatch, ProjectRow, ProjectsRepository } from '../projects.repository.js';

/** Ключи `fields`, разрешённые окну перехода/действия проекта (#856). */
const ALLOWED_PROJECT_FORM_FIELDS = new Set(['description', 'endDate', 'customFields']);

/** Зависимости для применения формы окна перехода/действия проекта. */
export interface ProjectWorkflowFormDeps {
  projects: ProjectsRepository;
  participants: ProjectParticipantsRepository;
  events: EventBus;
  customFields: CustomFieldRegistry;
  formulaCells: FormulaCells;
  formulaRecalc: ProjectFormulaRecalcService;
}

/** Применение полей окна перехода/действия проекта: `description`, `endDate`, `customFields`. */
export async function applyProjectWorkflowForm(
  deps: ProjectWorkflowFormDeps,
  tx: TransactionClient,
  projectId: string,
  actor: WorkflowActor,
  input: TransitionFormInput,
): Promise<WorkflowFormApplied> {
  const fields = input.fields ?? {};
  const unexpected = Object.keys(fields).filter((key) => !ALLOWED_PROJECT_FORM_FIELDS.has(key));
  if (unexpected.length > 0) {
    throw new DomainException(
      ErrorCode.WORKFLOW_TRANSITION_FORM_INVALID,
      'Project window does not accept non-project fields',
      { unexpected: unexpected.map((key) => `fields.${key}`), missing: [] },
    );
  }
  const project = await deps.projects.findById(projectId, tx);
  if (!project) throw DomainException.notFound('Project not found');
  if (project.archivedAt !== null) {
    throw new DomainException(ErrorCode.PROJECT_ARCHIVED, 'Archived project cannot be modified', {
      projectId,
    });
  }

  const patch: ProjectFieldsPatch = {};
  const changedFields: string[] = [];
  const appliedFields: WorkflowFormApplied['fields'] = {};
  const customFieldChanges: { fieldId: string; from: unknown; to: unknown }[] = [];

  if (fields.description !== undefined) {
    const nextDescription = fields.description ?? '';
    if (nextDescription !== project.description) {
      patch.description = nextDescription;
      appliedFields.description = { from: project.description, to: nextDescription };
      changedFields.push('description');
    }
  }
  if (fields.endDate !== undefined) {
    const currentIso = project.endsAt ? project.endsAt.toISOString().slice(0, 10) : null;
    const nextIso = fields.endDate ?? null;
    if (nextIso !== currentIso) {
      patch.endsAt = nextIso ? new Date(nextIso) : null;
      appliedFields.endDate = { from: currentIso, to: nextIso };
      changedFields.push('endDate');
    }
  }
  if (fields.customFields && Object.keys(fields.customFields).length > 0) {
    // Без `trusted: true`: автоматический переход с константами `writes` обязан проверять
    // видимость ссылочных UUID глазами актёра (исключает оракул секретных записей).
    const prepared = await deps.customFields.prepareUpdate(
      {
        current: asProjectRecord(project.customFields) as CustomFieldValues,
        patch: fields.customFields as Record<string, CustomFieldValue | null>,
        actor,
        target: { kind: 'project_type', id: project.typeId },
      },
      tx,
    );
    if (prepared.changes.length > 0) {
      const locked = await deps.formulaCells.lockedFieldIds(
        tx,
        'project',
        projectId,
        prepared.changes.map((change) => change.fieldId),
      );
      if (locked.size > 0) {
        throw new DomainException(
          ErrorCode.FORMULA_CELL_LOCKED,
          'Formula cell value is computed by its formula',
          { fields: [...locked] },
          422,
        );
      }
      patch.customFields = prepared.next as Prisma.InputJsonValue;
      for (const change of prepared.changes) {
        changedFields.push(`cf.${change.fieldId}`);
        appliedFields[`cf.${change.fieldId}`] = { from: change.from, to: change.to };
        customFieldChanges.push({
          fieldId: change.fieldId,
          from: eventValue(change.from),
          to: eventValue(change.to),
        });
      }
    }
  }

  if (changedFields.length > 0) {
    const next = await deps.projects.update(tx, projectId, patch);
    const cfIds = customFieldChanges.map((change) => change.fieldId);
    if (cfIds.length > 0) {
      await deps.formulaRecalc.recalcProjectAfterValuesChange(tx, actor.id, projectId, cfIds);
    }
    const clientChange = customFieldChanges.find(
      (change) => change.fieldId === SYSTEM_FIELD_IDS.projectClient,
    );
    await deps.events.emit(
      tx,
      PROJECT_EVENTS.UPDATED,
      {
        projectId,
        fields: changedFields,
        ...(customFieldChanges.length > 0 ? { customFieldChanges } : {}),
        ...(clientChange
          ? {
              clientId:
                typeof clientChange.to === 'string' && clientChange.to.length > 0
                  ? clientChange.to
                  : null,
              previousClientId:
                typeof clientChange.from === 'string' && clientChange.from.length > 0
                  ? clientChange.from
                  : null,
            }
          : {}),
        audience: await projectAudience(deps.participants, next, tx),
      },
      { actorId: actor.id, aggregateType: 'project', aggregateId: projectId },
    );
  }

  return { fields: appliedFields, timeEntryId: null, result: null };
}

/** Сборка множества ролей актора в проекте из карточки и проекции участников. */
export function rolesOfProjectActor(
  project: Pick<ProjectRow, 'managerId' | 'assistantIds'>,
  participants: readonly { userId: string; source: string }[],
  actorId: string,
): Set<ProjectRole> {
  const roles = new Set<ProjectRole>();
  if (project.managerId === actorId) roles.add('manager');
  if (Array.isArray(project.assistantIds) && project.assistantIds.includes(actorId)) {
    roles.add('assistant');
  }
  for (const row of participants) {
    if (row.userId !== actorId) continue;
    if (row.source === 'manager') roles.add('manager');
    else if (row.source === 'assistant') roles.add('assistant');
    else if (row.source === 'task' || row.source === 'member') roles.add('participant');
    else if (row.source === 'observer') roles.add('observer');
  }
  return roles;
}

/** Безопасное приведение JSONB-атрибутов проекта к словарю. */
export function asProjectRecord(raw: unknown): Record<string, unknown> {
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

/** Извлекает UUID помощников из JSONB-поля `assistantIds`. */
export function asAssistantIds(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string') : [];
}

/** Собирает payload события `project.stage_changed` (#856, #1416). */
export function buildProjectStageChangedPayload(params: {
  projectId: string;
  prev: Pick<ProjectRow, 'stageId' | 'systemState'>;
  next: Pick<ProjectRow, 'typeId' | 'workflowId' | 'name' | 'managerId' | 'assistantIds'>;
  target: { id: string; name: string; systemState: string; outcome?: string | null };
  meta: {
    transitionId: string | null;
    transitionName?: string;
    fromStageName?: string;
    cause: string;
    recordId?: string;
    comment?: string;
    commentLabel?: string;
    overriddenGates?: string[];
    overrideReason?: string;
    adminBypass?: boolean;
    automation?: boolean;
  };
  awaitingUserIds?: string[];
  audience: string[];
}): Record<string, unknown> {
  const { projectId, prev, next, target, meta, awaitingUserIds, audience } = params;
  const overridden = meta.overriddenGates?.length ? meta.overriddenGates : undefined;
  return {
    projectId,
    typeId: next.typeId,
    workflowId: next.workflowId,
    projectName: next.name,
    managerId: next.managerId,
    assistantIds: asAssistantIds(next.assistantIds),
    ...(awaitingUserIds !== undefined ? { awaitingUserIds } : {}),
    ...(meta.automation ? { automation: true } : {}),
    fromStageId: prev.stageId,
    ...(meta.fromStageName ? { fromStageName: meta.fromStageName.slice(0, 60) } : {}),
    toStageId: target.id,
    toStageName: target.name.slice(0, 60),
    fromSystemState: prev.systemState,
    toSystemState: target.systemState,
    toStageOutcome: target.outcome ?? null,
    transitionId: meta.transitionId,
    ...(meta.transitionName ? { transitionName: meta.transitionName.slice(0, 60) } : {}),
    cause: meta.cause,
    ...(meta.recordId ? { recordId: meta.recordId } : {}),
    ...(meta.comment ? { comment: meta.comment.slice(0, 2000) } : {}),
    ...(meta.commentLabel ? { commentLabel: meta.commentLabel.slice(0, 60) } : {}),
    ...(overridden ? { overriddenGates: overridden } : {}),
    ...(meta.overrideReason ? { overrideReason: meta.overrideReason.slice(0, 500) } : {}),
    ...(meta.adminBypass ? { adminBypass: true } : {}),
    audience,
  };
}

/**
 * Вычисляет множество `transitionId` созревших ручных вех схемы проекта (#1416):
 * к переходу сведены связи задач, веха НЕ `autoApply`, и все входящие задачи завершены
 * (`evalRes.ready === true`). Пока задачи идут или у проекта нет схемы/вех — множество пусто.
 */
export async function resolveReadyManualMilestoneIds(
  tx: TransactionClient,
  project: ProjectRow,
  milestones?: {
    evaluateMilestone(
      tx: TransactionClient,
      project: ProjectRow,
      transitionId: string,
    ): Promise<{ ready: boolean } | null>;
  },
): Promise<Set<string>> {
  const readyIds = new Set<string>();
  if (!milestones) return readyIds;
  const scheme = projectSchemeOf(project.schemeJson);
  const autoIds = new Set(scheme.milestones.filter((m) => m.autoApply).map((m) => m.transitionId));
  const candidateIds = new Set<string>();
  for (const edge of scheme.edges) {
    if (
      edge.enabled !== false &&
      edge.target.kind === 'project_transition' &&
      !autoIds.has(edge.target.transitionId)
    ) {
      candidateIds.add(edge.target.transitionId);
    }
  }
  for (const transitionId of candidateIds) {
    const evalRes = await milestones.evaluateMilestone(tx, project, transitionId);
    if (evalRes?.ready) readyIds.add(transitionId);
  }
  return readyIds;
}
