import { createHash } from 'node:crypto';
import {
  isFinalState,
  type ProjectSchemeCard,
  type ProjectSchemeEdge,
  type StepInputDescriptor,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { OrgStructureReader } from '../../../core/ports/org-structure.port.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { ProjectSchemeTaskRow } from '../../tasks/ports/task-origin-reader.port.js';
import type { TaskRefReader } from '../../tasks/ports/task-ref-reader.port.js';
import type { ProjectParticipantsRepository } from '../project-participants.repository.js';
import type { ProjectRow } from '../projects.repository.js';
import type { ProjectRoleResolverService } from '../roles/project-role-resolver.service.js';
import {
  buildSchemeAreaPickOptions,
  buildSchemeDepartmentPickOptions,
  buildSchemeFieldPickOptions,
} from './project-scheme-buttons-picks.helpers.js';
import { isSchemeCardActive, resolveTransparentTargets } from './scheme-graph.helpers.js';
import type { SchemeButtonContext } from './project-scheme-buttons.helpers.js';

/** Разворачивает активные целевые карточки связи `by_button` с учётом прозрачности выключенных карточек. */
export function resolveActiveButtonTargetCards(
  ctx: SchemeButtonContext,
  edge: ProjectSchemeEdge,
  stepPrefix: string,
): { card: ProjectSchemeCard; stepKey: string }[] {
  if (edge.target.kind !== 'card') return [];
  const { targetCardIds } = resolveTransparentTargets({
    scheme: ctx.scheme,
    edge,
    projectValues: ctx.projectValues,
    nodesByTreeNodeId: ctx.nodesByTreeNodeId,
    fieldIdByNumber: ctx.fieldIdByNumber,
  });
  const result: { card: ProjectSchemeCard; stepKey: string }[] = [];
  for (const targetCardId of targetCardIds) {
    const card = ctx.scheme.cards.find((c) => c.id === targetCardId);
    if (
      !card ||
      card.createdBy !== 'scheme' ||
      !isSchemeCardActive(
        ctx.scheme,
        card,
        ctx.projectValues,
        ctx.nodesByTreeNodeId,
        ctx.fieldIdByNumber,
      )
    ) {
      continue;
    }
    const directKey = `${stepPrefix}${edge.id}`;
    const rawKey = targetCardId === edge.target.cardId ? directKey : `${directKey}:${targetCardId}`;
    // Ограничение `stepInputDescriptorSchema.stepId` и `transitionFormInputSchema.steps`: ≤ 64 символа.
    const stepKey =
      rawKey.length <= 64
        ? rawKey
        : `${stepPrefix}h:${createHash('sha256').update(`${edge.id}:${targetCardId}`).digest('hex').slice(0, 24)}`;
    result.push({ card, stepKey });
  }
  return result;
}

/** Собирает `StepInputDescriptor` для связи «по кнопке» схемы проекта (#38 п.8). */
export function buildSchemeEdgeStepDescriptor(params: {
  stepId: string;
  card: ProjectSchemeCard;
  projectId: string;
  picks: import('@nodus/contracts').StepPickOption[] | null;
  defaultAssignee: { id: string; name: string } | null;
  pickPeople?: boolean;
}): StepInputDescriptor {
  const { stepId, card, projectId, picks, defaultAssignee, pickPeople = false } = params;
  const assignToPicked = card.quantity.kind === 'per_pick' && card.quantity.assignToPicked;
  const askOrEmpty = card.assignee.kind === 'ask' || !defaultAssignee ? 'required' : 'editable';
  const assignee =
    picks !== null
      ? assignToPicked
        ? 'editable'
        : askOrEmpty
      : pickPeople
        ? assignToPicked
          ? null
          : askOrEmpty
        : askOrEmpty;
  return {
    stepId,
    templateName: card.name,
    picks,
    assignee,
    defaultAssignee: picks !== null || (pickPeople && assignToPicked) ? null : defaultAssignee,
    folder: false,
    projectId,
    pickPeople,
    rows: false,
    rowDefaults: null,
    form: null,
  };
}

/** Активные не-наблюдатели секретного проекта (`null` для открытого проекта). */
export async function secretAllowedUserIds(
  tx: TransactionClient,
  project: { id: string; visibility: string; managerId: string },
  participants: ProjectParticipantsRepository,
  profiles: UserProfileReader,
): Promise<Set<string> | null> {
  if (project.visibility !== 'secret') return null;
  const rows = await participants.rowsOfProject(project.id, tx);
  const memberIds = [
    project.managerId,
    ...rows.filter((r) => r.source !== 'observer').map((r) => r.userId),
  ];
  return new Set(await profiles.filterActiveUserIds(memberIds, tx));
}

/** Собирает карту «уже выдано» (`value -> issued`) для `untilClosed` по единому `sourceRecordId`. */
export async function collectOpenIssuedByValue(params: {
  ctx: SchemeButtonContext;
  edge: ProjectSchemeEdge;
  card: ProjectSchemeCard;
  sourceRecordId: string;
  actor: { id: string; permissions: readonly string[] };
  taskRefs?: TaskRefReader;
}): Promise<Map<string, { taskId: string | null; name: string | null }>> {
  const result = new Map<string, { taskId: string | null; name: string | null }>();
  if (params.card.quantity.kind !== 'per_pick' || !params.card.quantity.untilClosed) return result;
  const prefix = `${params.sourceRecordId}:`;
  const openByVal = new Map<string, ProjectSchemeTaskRow>();
  for (const t of params.ctx.allTasks) {
    if (
      t.originCardId === params.card.id &&
      t.originStepId === `edge:${params.edge.id}` &&
      t.originValueKey?.startsWith(prefix) &&
      !isFinalState(t.systemState as Parameters<typeof isFinalState>[0])
    ) {
      openByVal.set(t.originValueKey.slice(prefix.length), t);
    }
  }
  if (openByVal.size === 0) return result;
  const ids = [...openByVal.values()].map((t) => t.id);
  const visible = params.taskRefs
    ? await params.taskRefs.visibleForMany(ids, params.actor)
    : new Set<string>();
  for (const [val, task] of openByVal) {
    result.set(
      val,
      visible.has(task.id) ? { taskId: task.id, name: task.title } : { taskId: null, name: null },
    );
  }
  return result;
}

/** Зависимости построения дескриптора окна для одной карточки связи «по кнопке». */
export interface SchemeCardDescriptorDeps {
  participants: ProjectParticipantsRepository;
  roleResolver: ProjectRoleResolverService;
  profiles: UserProfileReader;
  taskRefs?: TaskRefReader;
  org?: OrgStructureReader;
  resolveDefaultAssigneeRef: (
    tx: TransactionClient,
    project: ProjectRow,
    card: ProjectSchemeCard,
  ) => Promise<{ id: string; name: string } | null>;
}

/** Формирует дескриптор ввода `StepInputDescriptor` для одной карточки схемы с учётом источника и видимости. */
export async function buildDescriptorForSchemeCard(
  deps: SchemeCardDescriptorDeps,
  tx: TransactionClient,
  ctx: SchemeButtonContext,
  edge: ProjectSchemeEdge,
  card: ProjectSchemeCard,
  stepId: string,
  sourceRecordId: string,
  actor: { id: string; permissions: readonly string[] },
): Promise<StepInputDescriptor | null> {
  if (card.quantity.kind === 'single') {
    const defaultAssignee = await deps.resolveDefaultAssigneeRef(tx, ctx.project, card);
    return buildSchemeEdgeStepDescriptor({
      stepId,
      card,
      projectId: ctx.project.id,
      picks: null,
      defaultAssignee,
    });
  }
  if (card.quantity.source === 'scheme_areas') {
    const defaultAssignee = card.quantity.assignToPicked
      ? null
      : await deps.resolveDefaultAssigneeRef(tx, ctx.project, card);
    const picks = await buildSchemeAreaPickOptions({
      tx,
      ctx,
      edge,
      card,
      sourceRecordId,
      actor,
      roleResolver: deps.roleResolver,
      participants: deps.participants,
      profiles: deps.profiles,
      taskRefs: deps.taskRefs,
      defaultAssignee,
    });
    return buildSchemeEdgeStepDescriptor({
      stepId,
      card,
      projectId: ctx.project.id,
      picks,
      defaultAssignee,
    });
  }
  if (card.quantity.source === 'employees') {
    const defaultAssignee = card.quantity.assignToPicked
      ? null
      : await deps.resolveDefaultAssigneeRef(tx, ctx.project, card);
    return buildSchemeEdgeStepDescriptor({
      stepId,
      card,
      projectId: ctx.project.id,
      picks: null,
      defaultAssignee,
      pickPeople: true,
    });
  }
  if (card.quantity.source === 'departments') {
    const [allowedUserIds, issuedByValue, defaultAssignee] = await Promise.all([
      secretAllowedUserIds(tx, ctx.project, deps.participants, deps.profiles),
      collectOpenIssuedByValue({
        ctx,
        edge,
        card,
        sourceRecordId,
        actor,
        taskRefs: deps.taskRefs,
      }),
      card.quantity.assignToPicked
        ? Promise.resolve(null)
        : deps.resolveDefaultAssigneeRef(tx, ctx.project, card),
    ]);
    const picks = await buildSchemeDepartmentPickOptions({
      tx,
      departmentIds: card.quantity.departmentIds ?? [],
      org: deps.org,
      profiles: deps.profiles,
      allowedUserIds,
      issuedByValue,
      assignToPicked: card.quantity.assignToPicked,
      defaultAssignee,
    });
    return buildSchemeEdgeStepDescriptor({
      stepId,
      card,
      projectId: ctx.project.id,
      picks,
      defaultAssignee,
    });
  }
  if (card.quantity.source === 'field' && card.quantity.field) {
    const [issuedByValue, defaultAssignee] = await Promise.all([
      collectOpenIssuedByValue({
        ctx,
        edge,
        card,
        sourceRecordId,
        actor,
        taskRefs: deps.taskRefs,
      }),
      deps.resolveDefaultAssigneeRef(tx, ctx.project, card),
    ]);
    const picks = buildSchemeFieldPickOptions(
      ctx,
      card.quantity.field,
      issuedByValue,
      defaultAssignee,
    );
    return buildSchemeEdgeStepDescriptor({
      stepId,
      card,
      projectId: ctx.project.id,
      picks,
      defaultAssignee,
    });
  }
  return null;
}
