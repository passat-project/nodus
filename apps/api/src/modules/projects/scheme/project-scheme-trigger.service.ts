import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { projectFolderTreeOf, type ProjectSchemeEdge } from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import {
  TASK_ORIGIN_READER,
  type TaskOriginReader,
} from '../../tasks/ports/task-origin-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import {
  PROJECT_WORKFLOW_BRIDGE,
  type ProjectWorkflowBridge,
} from '../../workflows/ports/project-workflow-bridge.port.js';
import { ProjectNodesRepository, type ProjectNodeRow } from '../project-nodes.repository.js';
import { ProjectsRepository } from '../projects.repository.js';
import { ProjectSchemeEngineService } from './project-scheme-engine.service.js';
import { ProjectSchemeMilestoneService } from './project-scheme-milestone.service.js';
import {
  combinedTriggerRecordValues,
  evaluateJoinAllIncoming,
  isEdgeSatisfiedByTask,
  latestTasksByFolder,
  loadLockedTriggerContext,
  type LockedTriggerContext,
} from './project-scheme-trigger.helpers.js';
import { evaluateSchemeCondition } from './scheme-condition.helpers.js';
import {
  isSchemeCardActive,
  resolveScopedTargetFolders,
  resolveTaskSchemeCardId,
  resolveTransparentTargets,
} from './scheme-graph.helpers.js';

/**
 * Исполнитель автоматических связей («сама», триггеры) и автопереходов вех схемы проекта
 * (#38 п.7, п.9–12, п.19):
 * - берёт `FOR UPDATE` на строку проекта (сериализация с `PUT /projects/:id/scheme`);
 * - реагирует на события задач, папок и проектов (смена статуса, изменение поля);
 * - учитывает LCA, `joinMode: all/each` (с единым детерминированным ключом дедупа для `all`),
 *   прозрачность выключенных карточек/областей и журнал `workflow_rule_runs`.
 */
@Injectable()
export class ProjectSchemeTriggerService {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly projects: ProjectsRepository,
    private readonly nodes: ProjectNodesRepository,
    private readonly engine: ProjectSchemeEngineService,
    private readonly milestones: ProjectSchemeMilestoneService,
    @Inject(TASK_ORIGIN_READER) private readonly taskOrigins: TaskOriginReader,
    @Inject(PROJECT_WORKFLOW_BRIDGE) private readonly workflowBridge: ProjectWorkflowBridge,
    @Optional() @Inject(PROCESS_CATALOG_READER) private readonly catalog?: ProcessCatalogReader,
    @Optional() private readonly logger?: PinoLogger,
    @Optional() @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields?: CustomFieldRegistry,
  ) {
    this.logger?.setContext(ProjectSchemeTriggerService.name);
  }

  /** Обработка смены стадии или правки полей задачи проекта. */
  async onTaskEvent(params: {
    projectId: string;
    taskId: string;
    kind: 'stage_changed' | 'updated';
    changedFields?: ReadonlySet<string>;
  }): Promise<void> {
    await this.txRunner.run(async (tx) => {
      const ctx = await this.loadLockedContext(tx, params.projectId);
      if (!ctx) return;

      const sourceTask = ctx.allTasks.find((t) => t.id === params.taskId);
      if (!sourceTask) return;
      if (sourceTask.outcome === 'cancelled' || sourceTask.outcome === 'rejected') return;

      const sourceCardId = resolveTaskSchemeCardId(ctx.scheme, sourceTask, ctx.nodesById);
      if (!sourceCardId) return;

      const matchingEdges = ctx.scheme.edges.filter(
        (e) =>
          e.enabled !== false &&
          e.mode === 'auto' &&
          e.source.kind === 'card' &&
          e.source.cardId === sourceCardId,
      );
      if (matchingEdges.length === 0) return;

      const taskValues = combinedTriggerRecordValues(ctx.projectValues, ctx.nodesById, sourceTask);
      let touchedMilestone = false;
      for (const edge of matchingEdges) {
        if (edge.source.kind !== 'card') continue;
        const triggered =
          params.kind === 'updated'
            ? edge.source.trigger === 'field_changed' &&
              Boolean(edge.source.fieldKey && params.changedFields?.has(edge.source.fieldKey)) &&
              evaluateSchemeCondition(edge.source.condition, taskValues, ctx.fieldIdByNumber)
            : isEdgeSatisfiedByTask(edge, sourceTask, ctx.stageOrderMap) &&
              evaluateSchemeCondition(edge.source.condition, taskValues, ctx.fieldIdByNumber);
        if (!triggered) continue;
        if (
          await this.dispatchEdgeTargetsInTx(tx, ctx, edge, sourceTask.nodeId, {
            kind: 'task',
            id: sourceTask.id,
          })
        ) {
          touchedMilestone = true;
        }
      }
      if (touchedMilestone) await this.milestones.tryAutoApplyInTx(tx, ctx.project.id);
    });
  }

  /** Обработка правки полей папки (`nodeId !== null`) или проекта (`nodeId === null`) (#38 п.7). */
  async onFolderOrProjectFieldChanged(params: {
    projectId: string;
    nodeId: string | null;
    changedFields: ReadonlySet<string>;
  }): Promise<void> {
    if (params.changedFields.size === 0) return;
    await this.txRunner.run(async (tx) => {
      const ctx = await this.loadLockedContext(tx, params.projectId);
      if (!ctx) return;

      const fieldEdges = ctx.scheme.edges.filter(
        (e) =>
          e.enabled !== false &&
          e.mode === 'auto' &&
          e.source.kind === 'card' &&
          e.source.trigger === 'field_changed' &&
          Boolean(e.source.fieldKey && params.changedFields.has(e.source.fieldKey)),
      );
      if (fieldEdges.length === 0) return;

      let touchedMilestone = false;
      for (const edge of fieldEdges) {
        if (edge.source.kind !== 'card') continue;
        const srcCardId = edge.source.cardId;
        const cardTasks = ctx.allTasks.filter(
          (t) =>
            resolveTaskSchemeCardId(ctx.scheme, t, ctx.nodesById) === srcCardId &&
            (params.nodeId === null || t.nodeId === params.nodeId),
        );
        for (const latest of latestTasksByFolder(cardTasks)) {
          const values = combinedTriggerRecordValues(ctx.projectValues, ctx.nodesById, latest);
          if (!evaluateSchemeCondition(edge.source.condition, values, ctx.fieldIdByNumber))
            continue;
          const hit = await this.dispatchEdgeTargetsInTx(tx, ctx, edge, latest.nodeId, {
            kind: 'task',
            id: latest.id,
          });
          if (hit) touchedMilestone = true;
        }
      }
      if (touchedMilestone) await this.milestones.tryAutoApplyInTx(tx, ctx.project.id);
    });
  }

  /** Обработка перехода проекта в новый статус: исходящие связи статуса + готовые вехи. */
  async onProjectStageChanged(params: { projectId: string; toStageId: string }): Promise<void> {
    await this.txRunner.run(async (tx) => {
      const ctx = await this.loadLockedContext(tx, params.projectId);
      if (!ctx) return;

      const stageEdges = ctx.scheme.edges.filter(
        (e) =>
          e.enabled !== false &&
          e.mode === 'auto' &&
          e.source.kind === 'project_stage' &&
          e.source.stageId === params.toStageId,
      );
      for (const edge of stageEdges) {
        await this.dispatchEdgeTargetsInTx(tx, ctx, edge, null, {
          kind: 'project',
          id: ctx.project.id,
        });
      }
      await this.milestones.tryAutoApplyInTx(tx, ctx.project.id);
    });
  }

  /** Пробрасывает связь через прозрачные выключенные узлы и запускает все целевые карточки. */
  private async dispatchEdgeTargetsInTx(
    tx: TransactionClient,
    ctx: LockedTriggerContext,
    edge: ProjectSchemeEdge,
    sourceFolderId: string | null,
    sourceRecord: { kind: 'task' | 'project'; id: string },
  ): Promise<boolean> {
    const { targetCardIds, targetMilestoneTransitionIds } = resolveTransparentTargets({
      scheme: ctx.scheme,
      edge,
      projectValues: ctx.projectValues,
      nodesByTreeNodeId: ctx.nodesByTreeNodeId,
      fieldIdByNumber: ctx.fieldIdByNumber,
    });
    for (const targetCardId of targetCardIds) {
      await this.fireTargetCardInTx(tx, ctx, edge, targetCardId, sourceFolderId, sourceRecord);
    }
    return targetMilestoneTransitionIds.length > 0;
  }

  /** Создаёт работы целевой карточки в подходящих по LCA папках с учётом `joinMode` и дедупа. */
  private async fireTargetCardInTx(
    tx: TransactionClient,
    ctx: LockedTriggerContext,
    edge: ProjectSchemeEdge,
    targetCardId: string,
    sourceFolderId: string | null,
    sourceRecord: { kind: 'task' | 'project'; id: string },
  ): Promise<void> {
    const { project, scheme, allNodes } = ctx;
    const card = scheme.cards.find((c) => c.id === targetCardId);
    if (!card || card.createdBy !== 'scheme') return;
    if (
      !isSchemeCardActive(
        scheme,
        card,
        ctx.projectValues,
        ctx.nodesByTreeNodeId,
        ctx.fieldIdByNumber,
      )
    ) {
      return;
    }

    const area = card.areaId ? scheme.areas.find((a) => a.id === card.areaId) : null;
    const folderTree = projectFolderTreeOf(project.folderTreeJson);
    const targetFolders: (ProjectNodeRow | null)[] =
      card.areaId === null
        ? [null]
        : area
          ? (resolveScopedTargetFolders({
              folderTree,
              allNodes,
              sourceFolderId,
              targetTreeNodeId: area.treeNodeId,
            }) as ProjectNodeRow[])
          : [];

    for (const targetFolder of targetFolders) {
      const folderKey = targetFolder?.id ?? 'project';
      let ruleId = `scheme:${edge.id}`;
      let eventKey = `${edge.id}:${sourceRecord.id}:${folderKey}`;
      let stepId = `edge:${edge.id}`;
      let valueKey = `${folderKey}:${sourceRecord.id}`;

      // Для `joinMode === 'all'` с несколькими входящими используем единый детерминированный ключ
      // по карте всех удовлетворивших источников — исключаем дубли при повторных событиях (#38 п.9).
      if (card.joinMode === 'all') {
        const join = evaluateJoinAllIncoming({
          scheme,
          card,
          targetFolder,
          folderTree,
          allNodes,
          nodesById: ctx.nodesById,
          allTasks: ctx.allTasks,
          stageOrderMap: ctx.stageOrderMap,
          projectValues: ctx.projectValues,
          nodesByTreeNodeId: ctx.nodesByTreeNodeId,
          projectStageId: project.stageId,
          fieldIdByNumber: ctx.fieldIdByNumber,
        });
        if (!join.satisfied) {
          await this.workflowBridge.recordSchemeRuleRun?.(tx, {
            workflowId: project.workflowId,
            ruleId: `scheme:${edge.id}`,
            ruleName: card.name,
            recordKind: sourceRecord.kind,
            recordId: sourceRecord.id,
            eventId: `skip:${edge.id}:${sourceRecord.id}:${folderKey}`,
            status: 'skipped',
            reason: 'join_all_waiting',
          });
          continue;
        }
        if (join.incomingCount > 1) {
          ruleId = `scheme:card:${card.id}`;
          eventKey = `join:${card.id}:${folderKey}:${join.sourcePairsKey}`;
          stepId = 'join:all';
          valueKey = `${folderKey}:${join.sourcePairsKey}`;
        }
      }

      const recorded = this.workflowBridge.recordSchemeRuleRun
        ? await this.workflowBridge.recordSchemeRuleRun(tx, {
            workflowId: project.workflowId,
            ruleId,
            ruleName: card.name,
            recordKind: sourceRecord.kind,
            recordId: sourceRecord.id,
            eventId: eventKey,
            status: 'succeeded',
          })
        : true;
      if (!recorded) continue;

      await this.engine.createWorkForCardInTx({
        tx,
        project,
        card,
        folder: targetFolder,
        allNodes,
        creatorId: project.managerId,
        source: sourceRecord,
        stepId,
        valueKey,
      });
    }
  }

  /** Блокирует проект `FOR UPDATE` и загружает рабочий контекст схемы для обработки события. */
  private loadLockedContext(
    tx: TransactionClient,
    projectId: string,
  ): Promise<LockedTriggerContext | null> {
    return loadLockedTriggerContext(tx, projectId, {
      projects: this.projects,
      nodes: this.nodes,
      taskOrigins: this.taskOrigins,
      catalog: this.catalog,
      customFields: this.customFields,
    });
  }
}
