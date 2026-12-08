import { z } from 'zod';
import {
  customFieldIdOfKey,
  ErrorCode,
  type ProjectSchemeCard,
  type ProjectSchemeEdge,
  type TransitionFormInput,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { OrgStructureReader } from '../../../core/ports/org-structure.port.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { TaskRefReader } from '../../tasks/ports/task-ref-reader.port.js';
import type { ProjectParticipantsRepository } from '../project-participants.repository.js';
import type { ProjectRow } from '../projects.repository.js';
import type { ProjectRoleResolverService } from '../roles/project-role-resolver.service.js';
import { secretAllowedUserIds } from './project-scheme-buttons-desc.helpers.js';
import {
  buildSchemeFieldPickOptions,
  collectSchemeAreaCandidates,
  resolveFolderRecipientUserId,
} from './project-scheme-buttons-picks.helpers.js';
import {
  assertButtonPickedUserAllowed,
  buildPickedFolderExtraFields,
  hasOpenSchemeEdgeTask,
  targetFoldersForSingleSchemeCard,
  type SchemeButtonContext,
} from './project-scheme-buttons.helpers.js';
import type { ProjectSchemeEngineService } from './project-scheme-engine.service.js';

/** Зависимости исполнения связей «по кнопке» (#38 п.4, п.8; вынесено для I5 ≤ 300 строк). */
export interface SchemeButtonExecDeps {
  participants: ProjectParticipantsRepository;
  roleResolver: ProjectRoleResolverService;
  engine: ProjectSchemeEngineService;
  profiles: UserProfileReader;
  org?: OrgStructureReader;
  taskRefs?: TaskRefReader;
  resolveDefaultAssigneeId: (
    tx: TransactionClient,
    project: ProjectRow,
    card: ProjectSchemeCard,
  ) => Promise<string | null>;
}

/** Создаёт одиночную работу (`quantity.kind === 'single'`) с проверкой обязательного исполнителя. */
export async function executeSingleSchemeCard(
  deps: SchemeButtonExecDeps,
  tx: TransactionClient,
  ctx: SchemeButtonContext,
  edge: ProjectSchemeEdge,
  card: ProjectSchemeCard,
  actor: { id: string; permissions: readonly string[] },
  sourceRecord: { kind: 'project' | 'node' | 'task'; id: string },
  parentOrRelated: string | null,
  submission?: NonNullable<TransitionFormInput['steps']>[string],
): Promise<string[]> {
  const explicitAssignee = submission?.assignees?.[''];
  const defaultId = explicitAssignee
    ? explicitAssignee
    : await deps.resolveDefaultAssigneeId(tx, ctx.project, card);
  if (!defaultId) {
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'Assignee is required for scheme card in button dialog',
      { cardId: card.id, edgeId: edge.id },
    );
  }
  await assertButtonPickedUserAllowed({
    tx,
    project: ctx.project,
    userId: defaultId,
    profiles: deps.profiles,
    participants: deps.participants,
  });
  const deadline = card.deadline.kind === 'ask' ? submission?.deadlines?.[''] : undefined;
  const ids: string[] = [];
  for (const folder of targetFoldersForSingleSchemeCard(ctx, card)) {
    const taskId = await deps.engine.createWorkForCardInTx({
      tx,
      project: ctx.project,
      card,
      folder,
      allNodes: ctx.allNodes,
      creatorId: actor.id,
      source: sourceRecord,
      stepId: `edge:${edge.id}`,
      valueKey: `${sourceRecord.id}:${folder?.id ?? 'project'}`,
      overrideAssigneeId: defaultId,
      overrideDeadline: deadline,
      parentTaskId: parentOrRelated,
      relatedTaskId: parentOrRelated,
      dedupeMode: 'none',
    });
    if (taskId) ids.push(taskId);
  }
  return ids;
}

/** Создаёт работы по отмеченным вариантам (`scheme_areas`, `employees`, `departments`, `field`). */
export async function executePerPickSchemeCard(
  deps: SchemeButtonExecDeps,
  tx: TransactionClient,
  ctx: SchemeButtonContext,
  edge: ProjectSchemeEdge,
  card: ProjectSchemeCard,
  actor: { id: string; permissions: readonly string[] },
  sourceRecord: { kind: 'project' | 'node' | 'task'; id: string },
  parentOrRelated: string | null,
  submission?: NonNullable<TransitionFormInput['steps']>[string],
): Promise<string[]> {
  if (card.quantity.kind !== 'per_pick') return [];
  // Дедуплицируем отмеченные значения для защиты от амплификации задач при `untilClosed === false`.
  const pickedValues = [...new Set(submission?.picks ?? [])];
  if (pickedValues.length === 0) return [];
  const dedupeMode = card.quantity.untilClosed ? 'open_only' : 'none';
  const created: string[] = [];

  if (card.quantity.source === 'scheme_areas') {
    const { candidates } = collectSchemeAreaCandidates(ctx, edge, card, sourceRecord.id);
    const allowedFolderIds = new Set(candidates.map((c) => c.folder.id));
    const targetFolderFieldId = card.quantity.targetFolderField
      ? customFieldIdOfKey(card.quantity.targetFolderField)
      : null;
    const recipientFieldId = card.quantity.recipientField
      ? customFieldIdOfKey(card.quantity.recipientField)
      : null;
    // Fail-closed видимость задач в папках-кандидатах и состав секретного проекта (защита от утечки исполнителя).
    const pickedFolderSet = new Set(pickedValues);
    const candidateTaskIds = ctx.allTasks
      .filter((t) => t.nodeId !== null && pickedFolderSet.has(t.nodeId))
      .map((t) => t.id);
    const [visibleTaskIds, allowedUserIds] = await Promise.all([
      candidateTaskIds.length > 0 && deps.taskRefs
        ? deps.taskRefs.visibleForMany(candidateTaskIds, actor)
        : Promise.resolve(new Set<string>()),
      secretAllowedUserIds(tx, ctx.project, deps.participants, deps.profiles),
    ]);

    for (const pickedFolderId of pickedValues) {
      if (!allowedFolderIds.has(pickedFolderId)) {
        throw new DomainException(
          ErrorCode.VALIDATION_FAILED,
          'Picked folder is outside allowed scheme areas or scope',
          { folderId: pickedFolderId, edgeId: edge.id },
        );
      }
      const pickedFolder = ctx.nodesById.get(pickedFolderId)!;
      if (
        card.quantity.untilClosed &&
        hasOpenSchemeEdgeTask(ctx.allTasks, card.id, edge.id, sourceRecord.id, pickedFolderId)
      ) {
        continue;
      }
      const pickedAssignee =
        submission?.assignees?.[pickedFolderId] ??
        (await resolveFolderRecipientUserId({
          tx,
          ctx,
          folder: pickedFolder,
          card,
          participants: deps.participants,
          profiles: deps.profiles,
          resolveRole: (fieldId) =>
            deps.roleResolver.resolveRoleUserId(ctx.project.id, fieldId, tx),
          visibleTaskIds,
          allowedUserIds,
        }));
      if (pickedAssignee) {
        await assertButtonPickedUserAllowed({
          tx,
          project: ctx.project,
          userId: pickedAssignee,
          profiles: deps.profiles,
          participants: deps.participants,
        });
      }
      const finalAssignee = card.quantity.assignToPicked
        ? pickedAssignee
        : (submission?.assignees?.[pickedFolderId] ??
          submission?.assignees?.[''] ??
          (await deps.resolveDefaultAssigneeId(tx, ctx.project, card)));
      if (!finalAssignee) {
        throw new DomainException(
          ErrorCode.VALIDATION_FAILED,
          'Assignee is required for picked scheme work',
          { cardId: card.id, folderId: pickedFolderId },
        );
      }
      if (finalAssignee !== pickedAssignee) {
        await assertButtonPickedUserAllowed({
          tx,
          project: ctx.project,
          userId: finalAssignee,
          profiles: deps.profiles,
          participants: deps.participants,
        });
      }
      const extraCustomFields = buildPickedFolderExtraFields(
        targetFolderFieldId,
        recipientFieldId,
        pickedFolder.id,
        pickedAssignee,
      );
      const taskId = await deps.engine.createWorkForCardInTx({
        tx,
        project: ctx.project,
        card,
        folder: ctx.sourceFolder ?? pickedFolder,
        allNodes: ctx.allNodes,
        creatorId: actor.id,
        source: sourceRecord,
        stepId: `edge:${edge.id}`,
        valueKey: `${sourceRecord.id}:${pickedFolderId}`,
        overrideAssigneeId: finalAssignee,
        overrideDeadline:
          card.deadline.kind === 'ask' ? submission?.deadlines?.[pickedFolderId] : undefined,
        extraCustomFields,
        parentTaskId: parentOrRelated,
        relatedTaskId: parentOrRelated,
        targetNodeId:
          card.place === 'area_folder' ? pickedFolder.id : (ctx.sourceFolder?.id ?? null),
        dedupeMode,
      });
      if (taskId) created.push(taskId);
    }
    return created;
  }

  const allowedDepts =
    card.quantity.source === 'departments' ? new Set(card.quantity.departmentIds ?? []) : null;
  for (const pickedVal of pickedValues) {
    if (allowedDepts && !allowedDepts.has(pickedVal)) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Department is not allowed', {
        departmentId: pickedVal,
      });
    }
    if (card.quantity.source === 'employees' && !z.uuid().safeParse(pickedVal).success) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Employee id must be a valid UUID', {
        userId: pickedVal,
      });
    }
  }
  const deptHeads =
    card.quantity.source === 'departments' && deps.org && pickedValues.length > 0
      ? await deps.org.headsOf(pickedValues, tx)
      : new Map<string, string>();
  const allowedFieldValues =
    card.quantity.source === 'field' && card.quantity.field
      ? new Set(buildSchemeFieldPickOptions(ctx, card.quantity.field).map((o) => o.value))
      : null;

  for (const pickedVal of pickedValues) {
    if (allowedFieldValues && !allowedFieldValues.has(pickedVal)) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Field value is not allowed', {
        value: pickedVal,
      });
    }
    if (
      card.quantity.untilClosed &&
      hasOpenSchemeEdgeTask(ctx.allTasks, card.id, edge.id, sourceRecord.id, pickedVal)
    ) {
      continue;
    }
    const assigneeId = !card.quantity.assignToPicked
      ? (submission?.assignees?.[pickedVal] ??
        submission?.assignees?.[''] ??
        (await deps.resolveDefaultAssigneeId(tx, ctx.project, card)))
      : card.quantity.source === 'employees'
        ? pickedVal
        : (submission?.assignees?.[pickedVal] ??
          (card.quantity.source === 'departments' ? deptHeads.get(pickedVal) : null) ??
          (await deps.resolveDefaultAssigneeId(tx, ctx.project, card)));
    if (!assigneeId) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Assignee is required for picked scheme work',
        { cardId: card.id, value: pickedVal },
      );
    }
    await assertButtonPickedUserAllowed({
      tx,
      project: ctx.project,
      userId: assigneeId,
      profiles: deps.profiles,
      participants: deps.participants,
    });
    const taskId = await deps.engine.createWorkForCardInTx({
      tx,
      project: ctx.project,
      card,
      folder: ctx.sourceFolder,
      allNodes: ctx.allNodes,
      creatorId: actor.id,
      source: sourceRecord,
      stepId: `edge:${edge.id}`,
      valueKey: `${sourceRecord.id}:${pickedVal}`,
      overrideAssigneeId: assigneeId,
      overrideDeadline:
        card.deadline.kind === 'ask' ? submission?.deadlines?.[pickedVal] : undefined,
      parentTaskId: parentOrRelated,
      relatedTaskId: parentOrRelated,
      dedupeMode,
    });
    if (taskId) created.push(taskId);
  }
  return created;
}
