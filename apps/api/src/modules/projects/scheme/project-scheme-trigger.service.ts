import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { type ProjectSchemeEdge } from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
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
import { ProjectHoldersService } from '../holders/project-holders.service.js';
import { ProjectNodesRepository } from '../project-nodes.repository.js';
import { ProjectsRepository } from '../projects.repository.js';
import { ProjectSchemeEngineService } from './project-scheme-engine.service.js';
import { ProjectSchemeMilestoneService } from './project-scheme-milestone.service.js';
import { activeAutoEdges } from './project-scheme-trigger-ctx.helpers.js';
import { dispatchSchemeEdgeTargetsInTx } from './project-scheme-trigger-fire.helpers.js';
import {
  combinedTriggerRecordValues,
  isEdgeSatisfiedByTask,
  latestTasksByFolder,
  loadLockedTriggerContext,
  type LockedTriggerContext,
} from './project-scheme-trigger.helpers.js';
import { evaluateSchemeCondition } from './scheme-condition.helpers.js';
import { resolveTaskSchemeCardId, resolveTransparentTargets } from './scheme-graph.helpers.js';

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
    @Optional() private readonly featureFlags?: FeatureFlagService,
    @Optional() private readonly holders?: ProjectHoldersService,
  ) {
    this.logger?.setContext(ProjectSchemeTriggerService.name);
  }

  /** Обработка смены стадии или правки полей задачи проекта. */
  async onTaskEvent(params: {
    projectId: string;
    taskId: string;
    kind: 'stage_changed' | 'updated';
    changedFields?: ReadonlySet<string>;
    chain?: number;
  }): Promise<void> {
    const depth = params.chain ?? 0;
    await this.txRunner.run(async (tx) => {
      const ctx = await loadLockedTriggerContext(tx, params.projectId, this.ctxDeps());
      if (!ctx) return;

      const sourceTask = ctx.allTasks.find((t) => t.id === params.taskId);
      if (!sourceTask) return;
      if (sourceTask.outcome === 'cancelled' || sourceTask.outcome === 'rejected') {
        // Отмена/отклонение задачи может разблокировать авто-веху или ручную веху (#1416).
        if (ctx.scheme.milestones.some((m) => m.autoApply)) {
          await this.milestones.tryAutoApplyInTx(tx, ctx.project.id, depth);
        }
        if (ctx.scheme.edges.some((e) => e.target.kind === 'project_transition')) {
          await this.holders?.recompute(tx, ctx.project.id);
        }
        return;
      }

      const sourceCardId = resolveTaskSchemeCardId(ctx.scheme, sourceTask, ctx.nodesById);
      if (!sourceCardId) return;

      const matchingEdges = activeAutoEdges(
        ctx.scheme,
        (e) => e.source.kind === 'card' && e.source.cardId === sourceCardId,
      );
      if (matchingEdges.length === 0) return;

      const taskValues = combinedTriggerRecordValues(ctx.projectValues, ctx.nodesById, sourceTask);
      let touchedMilestone = false;
      let affectsMilestone = false;
      for (const edge of matchingEdges) {
        if (edge.source.kind !== 'card') continue;
        // Проверяем, влияет ли ребро на веху (даже если условие больше не выполняется при откате задачи).
        const transparent = resolveTransparentTargets({
          scheme: ctx.scheme,
          edge,
          projectValues: ctx.projectValues,
          nodesByTreeNodeId: ctx.nodesByTreeNodeId,
          fieldIdByNumber: ctx.fieldIdByNumber,
        });
        if (transparent.targetMilestoneTransitionIds.length > 0) {
          affectsMilestone = true;
        }
        const triggered =
          params.kind === 'updated'
            ? edge.source.trigger === 'field_changed' &&
              Boolean(edge.source.fieldKey && params.changedFields?.has(edge.source.fieldKey)) &&
              evaluateSchemeCondition(edge.source.condition, taskValues, ctx.fieldIdByNumber)
            : isEdgeSatisfiedByTask(edge, sourceTask, ctx.stageOrderMap) &&
              evaluateSchemeCondition(edge.source.condition, taskValues, ctx.fieldIdByNumber);
        if (!triggered) continue;
        if (
          await this.dispatchEdgeTargetsInTx(
            tx,
            ctx,
            edge,
            sourceTask.nodeId,
            { kind: 'task', id: sourceTask.id },
            depth,
          )
        ) {
          touchedMilestone = true;
        }
      }
      if (touchedMilestone) {
        await this.milestones.tryAutoApplyInTx(tx, ctx.project.id, depth);
      }
      if (touchedMilestone || affectsMilestone) {
        await this.holders?.recompute(tx, ctx.project.id);
      }
    });
  }

  /** Обработка правки полей папки (`nodeId !== null`) или проекта (`nodeId === null`) (#38 п.7). */
  async onFolderOrProjectFieldChanged(params: {
    projectId: string;
    nodeId: string | null;
    changedFields: ReadonlySet<string>;
    chain?: number;
  }): Promise<void> {
    if (params.changedFields.size === 0) return;
    const depth = params.chain ?? 0;
    await this.txRunner.run(async (tx) => {
      const ctx = await loadLockedTriggerContext(tx, params.projectId, this.ctxDeps());
      if (!ctx) return;

      const fieldEdges = activeAutoEdges(
        ctx.scheme,
        (e) =>
          e.source.kind === 'card' &&
          e.source.trigger === 'field_changed' &&
          Boolean(e.source.fieldKey && params.changedFields.has(e.source.fieldKey)),
      );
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
          const hit = await this.dispatchEdgeTargetsInTx(
            tx,
            ctx,
            edge,
            latest.nodeId,
            { kind: 'task', id: latest.id },
            depth,
          );
          if (hit) touchedMilestone = true;
        }
      }
      // Правка поля проекта/папки может выключить условие ветки вехи даже без прямой `field_changed`-связи.
      if (touchedMilestone || ctx.scheme.milestones.some((m) => m.autoApply)) {
        await this.milestones.tryAutoApplyInTx(tx, ctx.project.id, depth);
      }
      if (
        touchedMilestone ||
        ctx.scheme.edges.some((e) => e.target.kind === 'project_transition')
      ) {
        await this.holders?.recompute(tx, ctx.project.id);
      }
    });
  }

  /** Обработка перехода проекта в новый статус: исходящие связи статуса + готовые вехи. */
  async onProjectStageChanged(params: {
    projectId: string;
    toStageId: string;
    chain?: number;
  }): Promise<void> {
    const depth = params.chain ?? 0;
    await this.txRunner.run(async (tx) => {
      const ctx = await loadLockedTriggerContext(tx, params.projectId, this.ctxDeps());
      if (!ctx) return;

      const stageEdges = activeAutoEdges(
        ctx.scheme,
        (e) => e.source.kind === 'project_stage' && e.source.stageId === params.toStageId,
      );
      for (const edge of stageEdges) {
        await this.dispatchEdgeTargetsInTx(
          tx,
          ctx,
          edge,
          null,
          { kind: 'project', id: ctx.project.id },
          depth,
        );
      }
      await this.milestones.tryAutoApplyInTx(tx, ctx.project.id, depth);
      await this.holders?.recompute(tx, ctx.project.id);
    });
  }

  /** Обработка удаления папки проекта: сокращение состава может сделать веху готовой. */
  async onProjectNodeDeleted(params: { projectId: string; chain?: number }): Promise<void> {
    const depth = params.chain ?? 0;
    await this.txRunner.run(async (tx) => {
      const ctx = await loadLockedTriggerContext(tx, params.projectId, this.ctxDeps());
      if (!ctx) return;
      if (ctx.scheme.milestones.some((m) => m.autoApply)) {
        await this.milestones.tryAutoApplyInTx(tx, ctx.project.id, depth);
      }
      if (ctx.scheme.edges.some((e) => e.target.kind === 'project_transition')) {
        await this.holders?.recompute(tx, ctx.project.id);
      }
    });
  }

  /** Пробрасывает связь через прозрачные выключенные узлы и запускает все целевые карточки. */
  private dispatchEdgeTargetsInTx(
    tx: TransactionClient,
    ctx: LockedTriggerContext,
    edge: ProjectSchemeEdge,
    sourceFolderId: string | null,
    sourceRecord: { kind: 'task' | 'project'; id: string },
    depth: number,
  ): Promise<boolean> {
    return dispatchSchemeEdgeTargetsInTx(
      { engine: this.engine, workflowBridge: this.workflowBridge, logger: this.logger },
      tx,
      ctx,
      edge,
      sourceFolderId,
      sourceRecord,
      depth,
    );
  }

  /** Зависимости загрузки заблокированного контекста схемы. */
  private ctxDeps() {
    return {
      projects: this.projects,
      nodes: this.nodes,
      taskOrigins: this.taskOrigins,
      catalog: this.catalog,
      customFields: this.customFields,
      featureFlags: this.featureFlags,
    };
  }
}
