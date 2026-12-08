import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import {
  projectFolderTreeOf,
  projectSchemeOf,
  type ProjectSchemeDocument,
  type ProjectSchemeEdge,
} from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import {
  TASK_ORIGIN_READER,
  type ProjectSchemeTaskRow,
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
import { ProjectsRepository, type ProjectRow } from '../projects.repository.js';
import { ProjectSchemeEngineService } from './project-scheme-engine.service.js';
import { ProjectSchemeMilestoneService } from './project-scheme-milestone.service.js';
import {
  areAllIncomingSatisfied,
  isEdgeSatisfiedByTask,
} from './project-scheme-trigger.helpers.js';
import { evaluateSchemeCondition } from './scheme-condition.helpers.js';
import {
  groupNodesByTreeNodeId,
  isSchemeCardActive,
  resolveScopedTargetFolders,
  resolveTaskSchemeCardId,
  resolveTransparentTargets,
  type SchemeProjectNodeLike,
} from './scheme-graph.helpers.js';

/**
 * Исполнитель автоматических связей («сама», триггеры) и автопереходов вех схемы проекта
 * (#38 п.7, п.9–12, п.19):
 * - реагирует на события задач и проектов (смена статуса, изменение поля);
 * - учитывает ближайшую общую папку (LCA), режимы входа `all` / `each`, прозрачность
 *   выключенных карточек/областей и запрет срабатывания от отменённых/удалённых работ;
 * - ведёт дедупликацию и журнал запусков в общей таблице `workflow_rule_runs`;
 * - после каждого срабатывания проверяет готовность авто-вех проекта.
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
      const project = await this.projects.findById(params.projectId, tx);
      if (!project || project.archivedAt !== null) return;
      const scheme = projectSchemeOf(project.schemeJson);
      if (scheme.edges.length === 0 && scheme.milestones.length === 0) return;

      const [allNodes, allTasks] = await Promise.all([
        this.nodes.listByProject(project.id, tx),
        this.taskOrigins.projectSchemeTasks
          ? this.taskOrigins.projectSchemeTasks(project.id, tx)
          : Promise.resolve([]),
      ]);
      const sourceTask = allTasks.find((t) => t.id === params.taskId);
      if (!sourceTask) return;
      if (sourceTask.outcome === 'cancelled' || sourceTask.outcome === 'rejected') return;

      const nodesById = new Map<string, ProjectNodeRow>(allNodes.map((n) => [n.id, n]));
      const sourceCardId = resolveTaskSchemeCardId(scheme, sourceTask, nodesById);
      if (!sourceCardId) return;

      const matchingEdges = scheme.edges.filter(
        (e) =>
          e.enabled !== false &&
          e.mode === 'auto' &&
          e.source.kind === 'card' &&
          e.source.cardId === sourceCardId,
      );
      if (matchingEdges.length === 0) return;

      const stageOrderMap = await this.loadStageOrders(scheme);
      const projectValues = asRecord(project.customFields);
      const taskValues: Record<string, unknown> = {
        ...projectValues,
        ...(sourceTask.nodeId ? asRecord(nodesById.get(sourceTask.nodeId)?.customFields) : {}),
        ...sourceTask.customFields,
      };
      const nodesByTreeNodeId = groupNodesByTreeNodeId(allNodes);

      let touchedMilestone = false;
      for (const edge of matchingEdges) {
        if (edge.source.kind !== 'card') continue;
        const triggered =
          params.kind === 'updated'
            ? edge.source.trigger === 'field_changed' &&
              Boolean(edge.source.fieldKey && params.changedFields?.has(edge.source.fieldKey)) &&
              evaluateSchemeCondition(edge.source.condition, taskValues)
            : isEdgeSatisfiedByTask(edge, sourceTask, stageOrderMap) &&
              evaluateSchemeCondition(edge.source.condition, taskValues);
        if (!triggered) continue;

        const { targetCardIds, targetMilestoneTransitionIds } = resolveTransparentTargets({
          scheme,
          edge,
          projectValues,
          nodesByTreeNodeId,
        });
        if (targetMilestoneTransitionIds.length > 0) touchedMilestone = true;

        for (const targetCardId of targetCardIds) {
          await this.fireTargetCardInTx({
            tx,
            project,
            scheme,
            edge,
            targetCardId,
            sourceFolderId: sourceTask.nodeId,
            sourceRecord: { kind: 'task', id: sourceTask.id },
            allNodes,
            allTasks,
            stageOrderMap,
            projectValues,
            nodesByTreeNodeId,
          });
        }
      }

      if (touchedMilestone) {
        await this.milestones.tryAutoApplyInTx(tx, project.id);
      }
    });
  }

  /** Обработка перехода проекта в новый статус: исходящие связи статуса + готовые вехи. */
  async onProjectStageChanged(params: { projectId: string; toStageId: string }): Promise<void> {
    await this.txRunner.run(async (tx) => {
      const project = await this.projects.findById(params.projectId, tx);
      if (!project || project.archivedAt !== null) return;
      const scheme = projectSchemeOf(project.schemeJson);
      if (scheme.edges.length === 0 && scheme.milestones.length === 0) return;

      const [allNodes, allTasks] = await Promise.all([
        this.nodes.listByProject(project.id, tx),
        this.taskOrigins.projectSchemeTasks
          ? this.taskOrigins.projectSchemeTasks(project.id, tx)
          : Promise.resolve([]),
      ]);
      const projectValues = asRecord(project.customFields);
      const nodesByTreeNodeId = groupNodesByTreeNodeId(allNodes);
      const stageOrderMap = await this.loadStageOrders(scheme);

      const stageEdges = scheme.edges.filter(
        (e) =>
          e.enabled !== false &&
          e.mode === 'auto' &&
          e.source.kind === 'project_stage' &&
          e.source.stageId === params.toStageId,
      );
      for (const edge of stageEdges) {
        const { targetCardIds } = resolveTransparentTargets({
          scheme,
          edge,
          projectValues,
          nodesByTreeNodeId,
        });
        for (const targetCardId of targetCardIds) {
          await this.fireTargetCardInTx({
            tx,
            project,
            scheme,
            edge,
            targetCardId,
            sourceFolderId: null,
            sourceRecord: { kind: 'project', id: project.id },
            allNodes,
            allTasks,
            stageOrderMap,
            projectValues,
            nodesByTreeNodeId,
          });
        }
      }

      // Если проект перешёл в статус, из которого веха уже готова — применяем сразу (#38 п.12).
      await this.milestones.tryAutoApplyInTx(tx, project.id);
    });
  }

  /** Создаёт работы целевой карточки в подходящих по LCA папках с учётом `joinMode` и дедупа. */
  private async fireTargetCardInTx(params: {
    tx: TransactionClient;
    project: ProjectRow;
    scheme: ProjectSchemeDocument;
    edge: ProjectSchemeEdge;
    targetCardId: string;
    sourceFolderId: string | null;
    sourceRecord: { kind: 'task' | 'project'; id: string };
    allNodes: readonly ProjectNodeRow[];
    allTasks: readonly ProjectSchemeTaskRow[];
    stageOrderMap: ReadonlyMap<string, number>;
    projectValues: Readonly<Record<string, unknown>>;
    nodesByTreeNodeId: ReadonlyMap<string, readonly SchemeProjectNodeLike[]>;
  }): Promise<void> {
    const { tx, project, scheme, edge, targetCardId, allNodes } = params;
    const card = scheme.cards.find((c) => c.id === targetCardId);
    if (!card || card.createdBy !== 'scheme') return;
    if (!isSchemeCardActive(scheme, card, params.projectValues, params.nodesByTreeNodeId)) return;

    const area = card.areaId ? scheme.areas.find((a) => a.id === card.areaId) : null;
    const folderTree = projectFolderTreeOf(project.folderTreeJson);
    const targetFolders: (ProjectNodeRow | null)[] =
      card.areaId === null
        ? [null]
        : area
          ? (resolveScopedTargetFolders({
              folderTree,
              allNodes,
              sourceFolderId: params.sourceFolderId,
              targetTreeNodeId: area.treeNodeId,
            }) as ProjectNodeRow[])
          : [];

    const nodesById = new Map(allNodes.map((n) => [n.id, n] as const));

    for (const targetFolder of targetFolders) {
      // В режиме `joinMode === 'all'` проверяем, что все активные входящие связи карточки выполнены.
      if (card.joinMode === 'all') {
        const ready = areAllIncomingSatisfied({
          scheme,
          card,
          targetFolder,
          folderTree,
          allNodes,
          nodesById,
          allTasks: params.allTasks,
          stageOrderMap: params.stageOrderMap,
          projectValues: params.projectValues,
          nodesByTreeNodeId: params.nodesByTreeNodeId,
          projectStageId: project.stageId,
        });
        if (!ready) {
          await this.workflowBridge.recordSchemeRuleRun?.(tx, {
            workflowId: project.workflowId,
            ruleId: `scheme:${edge.id}`,
            ruleName: card.name,
            recordKind: params.sourceRecord.kind,
            recordId: params.sourceRecord.id,
            eventId: `skip:${edge.id}:${params.sourceRecord.id}:${targetFolder?.id ?? 'project'}`,
            status: 'skipped',
            reason: 'join_all_waiting',
          });
          continue;
        }
      }

      // Дедуп (папка × работа-источник × связь): новая работа того же источника запустит заново (#38 п.10).
      const eventKey = `${edge.id}:${params.sourceRecord.id}:${targetFolder?.id ?? 'project'}`;
      const recorded = this.workflowBridge.recordSchemeRuleRun
        ? await this.workflowBridge.recordSchemeRuleRun(tx, {
            workflowId: project.workflowId,
            ruleId: `scheme:${edge.id}`,
            ruleName: card.name,
            recordKind: params.sourceRecord.kind,
            recordId: params.sourceRecord.id,
            eventId: eventKey,
            status: 'succeeded',
          })
        : true;
      if (!recorded) continue;

      const valueKey =
        card.joinMode === 'each'
          ? `${targetFolder?.id ?? 'project'}:${params.sourceRecord.id}`
          : `${targetFolder?.id ?? 'project'}:${params.sourceRecord.id}`;

      await this.engine.createWorkForCardInTx({
        tx,
        project,
        card,
        folder: targetFolder,
        allNodes,
        // У автоматической связи «сама» постановщик — руководитель проекта (#38 «Правила»).
        creatorId: project.managerId,
        source: params.sourceRecord,
        stepId: `edge:${edge.id}`,
        valueKey,
      });
    }
  }

  private async loadStageOrders(scheme: ProjectSchemeDocument): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    if (!this.catalog) return map;
    const ids = [
      ...new Set(
        scheme.edges
          .map((e) => (e.source.kind === 'card' ? e.source.stageId : undefined))
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    if (ids.length === 0) return map;
    const stages = await this.catalog.stagesByIds(ids);
    for (const s of stages) map.set(s.id, s.sortOrder);
    return map;
  }
}

function asRecord(raw: unknown): Record<string, unknown> {
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}
