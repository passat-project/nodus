import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ErrorCode,
  Permission,
  projectSchemeOf,
  type AuthUser,
  type MilestoneWaitingItem,
  type WorkflowTransition,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  TASK_ORIGIN_READER,
  type TaskOriginReader,
} from '../../tasks/ports/task-origin-reader.port.js';
import { TASK_REF_READER, type TaskRefReader } from '../../tasks/ports/task-ref-reader.port.js';
import {
  WORKFLOW_ENGINE,
  type WorkflowEnginePort,
} from '../../workflows/ports/workflow-engine.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import { ProjectNodesRepository } from '../project-nodes.repository.js';
import { ProjectsRepository, type ProjectRow } from '../projects.repository.js';
import {
  isEdgeSatisfiedByTask,
  latestNonCancelledSchemeTask,
} from './project-scheme-trigger.helpers.js';
import {
  groupNodesByTreeNodeId,
  isSchemeCardActive,
  resolveTaskSchemeCardId,
  type SchemeProjectNodeLike,
} from './scheme-graph.helpers.js';

/** Результат оценки вехи (перехода статуса проекта, #38 п.12, п.17). */
export interface MilestoneEvaluation {
  transitionId: string;
  autoApply: boolean;
  /** Все сведённые связи выключены или не имеют папок в проекте (веха сама не применяется). */
  allInactive: boolean;
  /** Веха готова к автоприменению (`!allInactive && waiting.length === 0`). */
  ready: boolean;
  /** Все ожидаемые работы (без фильтрации по видимости). */
  waitingAll: MilestoneWaitingItem[];
}

/**
 * Сервис вех схемы проекта (#38 п.12, п.17, ADR-0065 п.8):
 * - оценивает выполнение всех сведённых к переходу проекта связей;
 * - дополняет `GET /projects/:id/transitions` полями `milestoneAutoApply`,
 *   `milestoneWaiting` (с фильтрацией по видимости актора!) и гейтом
 *   `blockedBy: [{ kind: 'scheme_milestone' }]` (обход руководством с причиной);
 * - автоматически переводит проект в следующий статус, когда веха готова.
 */
@Injectable()
export class ProjectSchemeMilestoneService {
  constructor(
    private readonly projects: ProjectsRepository,
    private readonly nodes: ProjectNodesRepository,
    @Inject(TASK_ORIGIN_READER) private readonly taskOrigins: TaskOriginReader,
    @Inject(TASK_REF_READER) private readonly taskRefs: TaskRefReader,
    @Inject(WORKFLOW_ENGINE) private readonly engine: WorkflowEnginePort,
    @Optional() @Inject(PROCESS_CATALOG_READER) private readonly catalog?: ProcessCatalogReader,
  ) {}

  /** Оценивает состояние вехи `transitionId` для проекта в транзакции. */
  /** Проверяет готовность вехи и право обхода с причиной перед выполнением перехода проекта (#38 п.12). */
  async assertCanExecuteTransition(
    tx: TransactionClient,
    project: ProjectRow,
    transitionId: string,
    user: AuthUser,
    body: { override?: boolean; reason?: string },
  ): Promise<void> {
    const evalRes = await this.evaluateMilestone(tx, project, transitionId);
    if (!evalRes || evalRes.waitingAll.length === 0) return;
    if (!body.override) {
      throw new DomainException(
        ErrorCode.WORKFLOW_TRANSITION_BLOCKED,
        'Project milestone is waiting for pending scheme works',
        { transitionId, waitingCount: evalRes.waitingAll.length },
        409,
      );
    }
    const canOverride =
      project.managerId === user.id ||
      (Array.isArray(project.assistantIds) &&
        (project.assistantIds as string[]).includes(user.id)) ||
      user.permissions.includes(Permission.PROJECT_MANAGE);
    if (!canOverride || !body.reason?.trim()) {
      throw new DomainException(
        ErrorCode.WORKFLOW_OVERRIDE_REASON_REQUIRED,
        'Milestone override requires project leadership and reason',
        { transitionId },
        422,
      );
    }
  }

  async evaluateMilestone(
    tx: TransactionClient,
    project: ProjectRow,
    transitionId: string,
  ): Promise<MilestoneEvaluation | null> {
    const scheme = projectSchemeOf(project.schemeJson);
    const milestone = scheme.milestones.find((m) => m.transitionId === transitionId);
    const incomingEdges = scheme.edges.filter(
      (e) =>
        e.enabled !== false &&
        e.target.kind === 'project_transition' &&
        e.target.transitionId === transitionId,
    );
    if (!milestone && incomingEdges.length === 0) return null;

    const autoApply = milestone?.autoApply ?? false;
    if (incomingEdges.length === 0) {
      return { transitionId, autoApply, allInactive: true, ready: false, waitingAll: [] };
    }

    const [allNodes, allTasks] = await Promise.all([
      this.nodes.listByProject(project.id, tx),
      this.taskOrigins.projectSchemeTasks
        ? this.taskOrigins.projectSchemeTasks(project.id, tx)
        : Promise.resolve([]),
    ]);

    const projectValues =
      project.customFields !== null && typeof project.customFields === 'object'
        ? (project.customFields as Record<string, unknown>)
        : {};
    const nodesByTreeNodeId = groupNodesByTreeNodeId(allNodes);
    const nodesById = new Map<string, SchemeProjectNodeLike>(allNodes.map((n) => [n.id, n]));
    const cardById = new Map(scheme.cards.map((c) => [c.id, c] as const));
    const areaById = new Map(scheme.areas.map((a) => [a.id, a] as const));

    // Кэш sortOrder целевых стадий связей `stage_at_least`.
    const targetStageOrder = new Map<string, number>();
    const neededStageIds = [
      ...new Set(
        incomingEdges
          .map((e) => (e.source.kind === 'card' ? e.source.stageId : undefined))
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    if (neededStageIds.length > 0 && this.catalog) {
      const stages = await this.catalog.stagesByIds(neededStageIds);
      for (const s of stages) targetStageOrder.set(s.id, s.sortOrder);
    }

    let activeUnits = 0;
    const waitingAll: MilestoneWaitingItem[] = [];

    for (const edge of incomingEdges) {
      if (edge.source.kind !== 'card') continue;
      const card = cardById.get(edge.source.cardId);
      if (!card || !isSchemeCardActive(scheme, card, projectValues, nodesByTreeNodeId)) {
        continue;
      }

      if (card.areaId === null) {
        activeUnits += 1;
        const cardTasks = allTasks.filter(
          (t) => resolveTaskSchemeCardId(scheme, t, nodesById) === card.id && t.nodeId === null,
        );
        const latest = latestNonCancelledSchemeTask(cardTasks);
        if (!latest || !isEdgeSatisfiedByTask(edge, latest, targetStageOrder)) {
          waitingAll.push({
            taskId: latest?.id ?? null,
            title: latest?.title ?? card.name,
            stageName: latest?.stageName ?? '—',
            folderId: null,
            folderName: null,
            cardId: card.id,
          });
        }
        continue;
      }

      const area = areaById.get(card.areaId);
      if (!area) continue;
      const areaNodes = nodesByTreeNodeId.get(area.treeNodeId) ?? [];
      for (const folder of areaNodes) {
        activeUnits += 1;
        const folderTasks = allTasks.filter(
          (t) =>
            resolveTaskSchemeCardId(scheme, t, nodesById) === card.id && t.nodeId === folder.id,
        );
        const latest = latestNonCancelledSchemeTask(folderTasks);
        if (!latest || !isEdgeSatisfiedByTask(edge, latest, targetStageOrder)) {
          waitingAll.push({
            taskId: latest?.id ?? null,
            title: latest?.title ?? card.name,
            stageName: latest?.stageName ?? '—',
            folderId: folder.id,
            folderName: folder.name,
            cardId: card.id,
          });
        }
      }
    }

    const allInactive = activeUnits === 0;
    return {
      transitionId,
      autoApply,
      allInactive,
      ready: !allInactive && waitingAll.length === 0,
      waitingAll,
    };
  }

  /** Дополняет переходы проекта сведениями о вехах (с фильтрацией видимости `waiting`, #38 п.17). */
  async decorateTransitions(
    tx: TransactionClient,
    projectId: string,
    user: AuthUser,
    transitions: WorkflowTransition[],
  ): Promise<WorkflowTransition[]> {
    if (transitions.length === 0) return transitions;
    const project = await this.projects.findById(projectId, tx);
    if (!project) return transitions;
    const scheme = projectSchemeOf(project.schemeJson);
    if (
      scheme.milestones.length === 0 &&
      !scheme.edges.some((e) => e.target.kind === 'project_transition')
    ) {
      return transitions;
    }

    const canOverride =
      project.managerId === user.id ||
      (Array.isArray(project.assistantIds) &&
        (project.assistantIds as string[]).includes(user.id)) ||
      user.permissions.includes(Permission.PROJECT_MANAGE);

    return Promise.all(
      transitions.map(async (transition) => {
        const evalRes = await this.evaluateMilestone(tx, project, transition.id);
        if (!evalRes) return transition;
        // Фильтруем список ожидаемых задач по видимости смотрящего (I8: без утечки скрытых задач).
        const taskIds = evalRes.waitingAll
          .map((w) => w.taskId)
          .filter((id): id is string => id !== null);
        const visibleSet =
          taskIds.length > 0
            ? await this.taskRefs.visibleForMany(taskIds, user)
            : new Set<string>();
        const visibleWaiting: MilestoneWaitingItem[] = evalRes.waitingAll.map((item) =>
          item.taskId && !visibleSet.has(item.taskId)
            ? { ...item, taskId: null, title: '—', stageName: '—' }
            : item,
        );
        const hiddenCount = evalRes.waitingAll.filter(
          (item) => item.taskId !== null && !visibleSet.has(item.taskId),
        ).length;
        const nextBlocked =
          evalRes.waitingAll.length > 0
            ? [
                ...(transition.blockedBy ?? []),
                {
                  kind: 'scheme_milestone' as const,
                  title: transition.name,
                  count: evalRes.waitingAll.length,
                  ...(hiddenCount > 0 ? { hiddenCount } : {}),
                },
              ]
            : transition.blockedBy;
        return {
          ...transition,
          milestoneAutoApply: evalRes.autoApply,
          milestoneWaiting: visibleWaiting,
          ...(nextBlocked && nextBlocked.length > 0 ? { blockedBy: nextBlocked } : {}),
          ...(evalRes.waitingAll.length > 0
            ? {
                canOverride:
                  (transition.blockedBy?.length ?? 0) === 0
                    ? canOverride
                    : transition.canOverride && canOverride,
              }
            : {}),
        };
      }),
    );
  }

  /**
   * Проверяет все авто-вехи текущего статуса проекта и автоматически применяет первую готовую (#38 п.12).
   * Возвращает `{ applied: true, transitionId }` при срабатывании.
   */
  async tryAutoApplyInTx(
    tx: TransactionClient,
    projectId: string,
  ): Promise<{ applied: boolean; transitionId?: string }> {
    const project = await this.projects.findById(projectId, tx);
    if (!project || project.archivedAt !== null) return { applied: false };
    const scheme = projectSchemeOf(project.schemeJson);
    const autoMilestones = scheme.milestones.filter((m) => m.autoApply);
    if (autoMilestones.length === 0) return { applied: false };

    const systemUser: AuthUser = {
      id: project.managerId,
      email: 'scheme@nodus.local',
      displayName: 'Схема проекта',
      permissions: [Permission.PROJECT_MANAGE],
    };
    const available = await this.engine.available(tx, projectId, 'project', systemUser);
    for (const milestone of autoMilestones) {
      const tr = available.find((t) => t.id === milestone.transitionId);
      if (!tr) continue;
      // Если переход заблокирован сторонними гейтами — веха ждёт.
      if ((tr.blockedBy?.length ?? 0) > 0) continue;
      const evalRes = await this.evaluateMilestone(tx, project, milestone.transitionId);
      if (!evalRes?.ready) continue;
      await this.engine.execute(
        tx,
        projectId,
        'project',
        systemUser,
        { transitionId: milestone.transitionId },
        {},
      );
      return { applied: true, transitionId: milestone.transitionId };
    }
    return { applied: false };
  }
}
