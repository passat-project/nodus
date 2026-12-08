import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  customFieldIdOfKey,
  projectSchemeOf,
  type ProjectSchemeCard,
  type StepInputDescriptor,
  type TransitionFormInput,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type {
  ProjectSchemeButtonsPort,
  SchemeButtonTrigger,
} from '../../../core/ports/project-scheme-buttons.port.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import {
  TASK_ORIGIN_READER,
  type TaskOriginReader,
} from '../../tasks/ports/task-origin-reader.port.js';
import { TASK_REF_READER, type TaskRefReader } from '../../tasks/ports/task-ref-reader.port.js';
import { ProjectNodesRepository } from '../project-nodes.repository.js';
import { ProjectsRepository, type ProjectRow } from '../projects.repository.js';
import { ProjectRoleResolverService } from '../roles/project-role-resolver.service.js';
import { ProjectSchemeEngineService } from './project-scheme-engine.service.js';
import {
  buildSchemeAreaPickOptions,
  resolveFolderRecipientUserId,
} from './project-scheme-buttons-picks.helpers.js';
import {
  asJsonRecord,
  buildPickedFolderExtraFields,
  buildSchemeEdgeStepDescriptor,
  filterMatchingButtonEdges,
  hasOpenSchemeEdgeTask,
  SCHEME_EDGE_STEP_PREFIX,
  targetFoldersForSingleSchemeCard,
  triggerSourceMeta,
  type SchemeButtonContext,
} from './project-scheme-buttons.helpers.js';
import {
  groupNodesByTreeNodeId,
  isSchemeCardActive,
  resolveTaskSchemeCardId,
} from './scheme-graph.helpers.js';

/**
 * Реализация порта `PROJECT_SCHEME_BUTTONS` (#38 п.4, п.8):
 * - формирует `StepInputDescriptor[]` для связей `mode='by_button'` (включая источник
 *   отметок `scheme_areas` с `defaultChecked`, `reusePreviousOnRepeat`, `untilClosed`
 *   и исполнителем «ответственный главной работы папки, иначе роль»);
 * - исполняет подтверждённые пользователем связи в той же транзакции нажатия кнопки.
 */
@Injectable()
export class ProjectSchemeButtonsProvider implements ProjectSchemeButtonsPort {
  constructor(
    private readonly projects: ProjectsRepository,
    private readonly nodes: ProjectNodesRepository,
    private readonly roleResolver: ProjectRoleResolverService,
    private readonly engine: ProjectSchemeEngineService,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    @Inject(TASK_ORIGIN_READER) private readonly taskOrigins: TaskOriginReader,
    @Optional() @Inject(TASK_REF_READER) private readonly taskRefs?: TaskRefReader,
  ) {}

  async inputsForButton(
    tx: TransactionClient,
    trigger: SchemeButtonTrigger,
    actor: { id: string; permissions: readonly string[] },
  ): Promise<StepInputDescriptor[]> {
    const ctx = await this.loadTriggerContext(tx, trigger);
    if (!ctx || ctx.matchingEdges.length === 0) return [];

    const descriptors: StepInputDescriptor[] = [];
    for (const edge of ctx.matchingEdges) {
      if (edge.target.kind !== 'card') continue;
      const targetCardId = edge.target.cardId;
      const card = ctx.scheme.cards.find((c) => c.id === targetCardId);
      if (!card || card.createdBy !== 'scheme') continue;
      if (!isSchemeCardActive(ctx.scheme, card, ctx.projectValues, ctx.nodesByTreeNodeId)) {
        continue;
      }

      const stepId = `${SCHEME_EDGE_STEP_PREFIX}${edge.id}`;
      if (card.quantity.kind === 'per_pick' && card.quantity.source === 'scheme_areas') {
        const picks = await buildSchemeAreaPickOptions({
          tx,
          ctx,
          edge,
          card,
          actor,
          roleResolver: this.roleResolver,
          profiles: this.profiles,
          taskRefs: this.taskRefs,
        });
        descriptors.push(
          buildSchemeEdgeStepDescriptor({
            stepId,
            card,
            projectId: ctx.project.id,
            picks,
            defaultAssignee: null,
          }),
        );
      } else if (card.quantity.kind === 'single') {
        const defaultAssignee = await this.resolveDefaultAssigneeRef(tx, ctx.project, card);
        descriptors.push(
          buildSchemeEdgeStepDescriptor({
            stepId,
            card,
            projectId: ctx.project.id,
            picks: null,
            defaultAssignee,
          }),
        );
      }
    }
    return descriptors;
  }

  async executeForButton(
    tx: TransactionClient,
    trigger: SchemeButtonTrigger,
    actor: { id: string; permissions: readonly string[] },
    stepInputs?: TransitionFormInput['steps'],
  ): Promise<string[]> {
    const ctx = await this.loadTriggerContext(tx, trigger);
    if (!ctx || ctx.matchingEdges.length === 0) return [];

    const createdIds: string[] = [];
    const { sourceRecord, parentOrRelated } = triggerSourceMeta(trigger);

    for (const edge of ctx.matchingEdges) {
      if (edge.target.kind !== 'card') continue;
      const targetCardId = edge.target.cardId;
      const card = ctx.scheme.cards.find((c) => c.id === targetCardId);
      if (!card || card.createdBy !== 'scheme') continue;
      if (!isSchemeCardActive(ctx.scheme, card, ctx.projectValues, ctx.nodesByTreeNodeId)) continue;

      const submission = stepInputs?.[`${SCHEME_EDGE_STEP_PREFIX}${edge.id}`];
      if (card.quantity.kind === 'per_pick' && card.quantity.source === 'scheme_areas') {
        const pickedValues = submission?.picks ?? [];
        const targetFolderFieldId = card.quantity.targetFolderField
          ? customFieldIdOfKey(card.quantity.targetFolderField)
          : null;
        const recipientFieldId = card.quantity.recipientField
          ? customFieldIdOfKey(card.quantity.recipientField)
          : null;
        for (const pickedFolderId of pickedValues) {
          const pickedFolder = ctx.nodesById.get(pickedFolderId);
          if (!pickedFolder) continue;
          if (
            card.quantity.untilClosed &&
            hasOpenSchemeEdgeTask(ctx.allTasks, card.id, edge.id, sourceRecord.id, pickedFolderId)
          ) {
            continue;
          }
          const pickedAssignee =
            submission?.assignees?.[pickedFolderId] ??
            (await resolveFolderRecipientUserId({
              ctx,
              folder: pickedFolder,
              card,
              resolveRole: (fieldId) =>
                this.roleResolver.resolveRoleUserId(ctx.project.id, fieldId, tx),
            }));
          const extraCustomFields = buildPickedFolderExtraFields(
            targetFolderFieldId,
            recipientFieldId,
            pickedFolder.id,
            pickedAssignee,
          );
          const taskId = await this.engine.createWorkForCardInTx({
            tx,
            project: ctx.project,
            card,
            folder: ctx.sourceFolder ?? pickedFolder,
            allNodes: ctx.allNodes,
            creatorId: actor.id,
            source: sourceRecord,
            stepId: `edge:${edge.id}`,
            valueKey: `${sourceRecord.id}:${pickedFolderId}`,
            overrideAssigneeId: card.quantity.assignToPicked ? pickedAssignee : undefined,
            overrideDeadline: submission?.deadlines?.[pickedFolderId],
            extraCustomFields,
            parentTaskId: parentOrRelated,
            relatedTaskId: parentOrRelated,
            targetNodeId:
              card.place === 'area_folder' ? pickedFolder.id : (ctx.sourceFolder?.id ?? null),
          });
          if (taskId) createdIds.push(taskId);
        }
      } else if (card.quantity.kind === 'single') {
        for (const folder of targetFoldersForSingleSchemeCard(ctx, card)) {
          const taskId = await this.engine.createWorkForCardInTx({
            tx,
            project: ctx.project,
            card,
            folder,
            allNodes: ctx.allNodes,
            creatorId: actor.id,
            source: sourceRecord,
            stepId: `edge:${edge.id}`,
            valueKey: `${sourceRecord.id}:${folder?.id ?? 'project'}`,
            overrideAssigneeId: submission?.assignees?.[''],
            overrideDeadline: submission?.deadlines?.[''],
            parentTaskId: parentOrRelated,
            relatedTaskId: parentOrRelated,
          });
          if (taskId) createdIds.push(taskId);
        }
      }
    }
    return createdIds;
  }

  private async loadTriggerContext(
    tx: TransactionClient,
    trigger: SchemeButtonTrigger,
  ): Promise<SchemeButtonContext | null> {
    const { projectId, initialFolderId } = await this.resolveTriggerLocation(tx, trigger);
    if (!projectId) return null;
    const project = await this.projects.findById(projectId, tx);
    if (!project || project.archivedAt !== null) return null;
    const scheme = projectSchemeOf(project.schemeJson);
    const buttonEdges = scheme.edges.filter((e) => e.enabled !== false && e.mode === 'by_button');
    if (buttonEdges.length === 0) return null;

    const [allNodes, allTasks] = await Promise.all([
      this.nodes.listByProject(project.id, tx),
      this.taskOrigins.projectSchemeTasks?.(project.id, tx) ?? Promise.resolve([]),
    ]);
    const nodesById = new Map(allNodes.map((n) => [n.id, n] as const));
    const sourceTask =
      trigger.kind === 'task_transition' || trigger.kind === 'task_action'
        ? (allTasks.find((t) => t.id === trigger.taskId) ?? null)
        : null;
    if ((trigger.kind === 'task_transition' || trigger.kind === 'task_action') && !sourceTask) {
      return null;
    }
    const sourceFolderId = sourceTask ? sourceTask.nodeId : initialFolderId;
    const sourceCardId = sourceTask ? resolveTaskSchemeCardId(scheme, sourceTask, nodesById) : null;
    const sourceFolder = sourceFolderId ? (nodesById.get(sourceFolderId) ?? null) : null;
    const sourceAreaIds = new Set(
      sourceFolder?.treeNodeId
        ? scheme.areas.filter((a) => a.treeNodeId === sourceFolder.treeNodeId).map((a) => a.id)
        : [],
    );
    const projectValues = asJsonRecord(project.customFields);
    return {
      project,
      scheme,
      allNodes,
      allTasks,
      nodesById,
      nodesByTreeNodeId: groupNodesByTreeNodeId(allNodes),
      projectValues,
      sourceFolder,
      sourceTask,
      matchingEdges: filterMatchingButtonEdges({
        buttonEdges,
        trigger,
        sourceCardId,
        sourceAreaIds,
        projectValues,
        sourceTask,
      }),
    };
  }

  private async resolveTriggerLocation(tx: TransactionClient, trigger: SchemeButtonTrigger) {
    if (trigger.kind === 'project_transition' || trigger.kind === 'project_action') {
      return { projectId: trigger.projectId, initialFolderId: null };
    }
    if (trigger.kind === 'folder_action') {
      return { projectId: trigger.projectId, initialFolderId: trigger.nodeId };
    }
    const [ref] = this.taskRefs ? await this.taskRefs.refs([trigger.taskId], tx) : [];
    return ref && !ref.deleted && ref.projectId
      ? { projectId: ref.projectId, initialFolderId: ref.nodeId ?? null }
      : { projectId: null, initialFolderId: null };
  }

  private async resolveDefaultAssigneeRef(
    tx: TransactionClient,
    project: ProjectRow,
    card: ProjectSchemeCard,
  ): Promise<{ id: string; name: string } | null> {
    const uid =
      card.assignee.kind === 'project_type_role'
        ? await this.roleResolver.resolveRoleUserId(project.id, card.assignee.fieldId, tx)
        : card.assignee.kind === 'project_role' && card.assignee.role === 'manager'
          ? project.managerId
          : null;
    if (!uid) return null;
    const [ref] = await this.profiles.findRefs([uid], tx);
    return { id: uid, name: ref?.displayName ?? '' };
  }
}
