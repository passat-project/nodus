import {
  Permission,
  PROJECT_EVENTS,
  type CustomFieldValue,
  type TransitionBlockReason,
} from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type {
  WorkflowActor,
  WorkflowActorSubject,
} from '../../../core/ports/workflow-entity.port.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import { projectAudience } from '../project-audience.js';
import type { ProjectFormulaRecalcService } from '../project-formula-recalc.service.js';
import type { ProjectParticipantsRepository } from '../project-participants.repository.js';
import { eventValue } from '../project-structure.values.js';
import type { ProjectsRepository } from '../projects.repository.js';
import type { ProjectSchemeMilestoneService } from '../scheme/project-scheme-milestone.service.js';
import {
  asProjectRecord,
  resolveReadyManualMilestoneIds,
  rolesOfProjectActor,
} from './project-workflow-adapter.helpers.js';

/** Системный субъект `awaitingOf` (внутренний расчёт держателей без HTTP-актора, #1416). */
const AWAITING_NOBODY_ID = '00000000-0000-0000-0000-000000000000';

/** Проверяет блокирующие вехи схемы проекта внутри `WorkflowEngine.execute`. */
export async function evaluateProjectTransitionGateReasons(
  deps: { projects: ProjectsRepository; milestones?: ProjectSchemeMilestoneService },
  tx: TransactionClient,
  projectId: string,
  transition: { id: string; name: string },
): Promise<TransitionBlockReason[]> {
  if (!deps.milestones) return [];
  const project = await deps.projects.findById(projectId, tx);
  if (!project) return [];
  const evalRes = await deps.milestones.evaluateMilestone(tx, project, transition.id);
  if (!evalRes || evalRes.waitingAll.length === 0) return [];
  return [{ kind: 'scheme_milestone', title: transition.name, count: evalRes.waitingAll.length }];
}

/** Собирает субъект и факты проекта для проверки условий и гейтов движка процессов. */
export async function buildProjectWorkflowSubject(
  deps: {
    projects: ProjectsRepository;
    participants: ProjectParticipantsRepository;
    customFields: CustomFieldRegistry;
    milestones?: ProjectSchemeMilestoneService;
  },
  tx: TransactionClient,
  projectId: string,
  actor: WorkflowActor,
  options?: { awaitingProbe?: boolean },
): Promise<WorkflowActorSubject> {
  const project = await deps.projects.findById(projectId, tx);
  if (!project) throw DomainException.notFound('Project not found');
  const participantRows = await deps.participants.rowsOfProject(projectId, tx);
  const projectRoles = rolesOfProjectActor(project, participantRows, actor.id);
  const isAwaitingProbe =
    options?.awaitingProbe === true &&
    actor.id === AWAITING_NOBODY_ID &&
    actor.permissions.length === 0;
  if (!isAwaitingProbe && project.visibility === 'secret' && projectRoles.size === 0) {
    if (!actor.permissions.includes(Permission.PROJECT_VIEW_SECRET)) {
      throw DomainException.notFound('Project not found');
    }
    throw DomainException.forbidden('Only secret project members can run workflow actions');
  }
  const isMgmt = projectRoles.has('manager') || projectRoles.has('assistant');
  const hasManagePerm = actor.permissions.includes(Permission.PROJECT_MANAGE);
  const definitions = await deps.customFields.definitions(
    { target: { kind: 'project_type', id: project.typeId } },
    tx,
  );
  const readyManualMilestoneIds = isAwaitingProbe
    ? await resolveReadyManualMilestoneIds(tx, project, deps.milestones)
    : undefined;
  return {
    workflowId: project.workflowId,
    typeId: project.typeId,
    stageId: project.stageId,
    roles: projectRoles,
    bypassConditions: hasManagePerm,
    canOverrideGates: isMgmt || hasManagePerm,
    actsWithoutConditions: isMgmt,
    projectRoles,
    includeAwaitingTransitionIds: readyManualMilestoneIds,
    facts: {
      stageId: project.stageId,
      acceptRequired: false,
      creatorIsAssignee: false,
      openSubtasks: 0,
      reviewSubtasks: 0,
      checklistDone: 0,
      checklistTotal: 0,
      spentMinutes: 0,
      description: project.description,
      deadline: null,
      assigneeId: null,
      plannedMinutes: null,
      hasResult: false,
      resultFileCount: 0,
      customFields: asProjectRecord(project.customFields),
      activeCustomFieldIds: new Set(definitions.map((definition) => definition.id)),
      filledFields: { endDate: project.endsAt !== null },
    },
  };
}

/** Записывает выданные кнопкой номера в атрибуты проекта и пересчитывает формулы. */
export async function applyProjectWorkflowNumbers(
  deps: {
    projects: ProjectsRepository;
    participants: ProjectParticipantsRepository;
    formulaRecalc: ProjectFormulaRecalcService;
    events: EventBus;
  },
  tx: TransactionClient,
  projectId: string,
  actorId: string,
  numbers: Readonly<Record<string, string>>,
): Promise<void> {
  const project = await deps.projects.findById(projectId, tx);
  if (!project) return;
  const current = asProjectRecord(project.customFields);
  const nextValues = { ...current, ...numbers };
  const next = await deps.projects.update(tx, projectId, {
    customFields: nextValues as Prisma.InputJsonValue,
  });
  const fieldIds = Object.keys(numbers);
  if (fieldIds.length > 0) {
    await deps.formulaRecalc.recalcProjectAfterValuesChange(tx, actorId, projectId, fieldIds);
  }
  await deps.events.emit(
    tx,
    PROJECT_EVENTS.UPDATED,
    {
      projectId,
      fields: fieldIds.map((fieldId) => `cf.${fieldId}`),
      customFieldChanges: fieldIds.map((fieldId) => ({
        fieldId,
        from: eventValue((current[fieldId] as CustomFieldValue | null | undefined) ?? null),
        to: numbers[fieldId] ?? null,
      })),
      audience: await projectAudience(deps.participants, next, tx),
    },
    { actorId, aggregateType: 'project', aggregateId: projectId },
  );
}
