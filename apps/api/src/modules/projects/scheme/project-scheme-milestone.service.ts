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
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import {
  TASK_ORIGIN_READER,
  type TaskOriginReader,
} from '../../tasks/ports/task-origin-reader.port.js';
import { TASK_REF_READER, type TaskRefReader } from '../../tasks/ports/task-ref-reader.port.js';
import {
  PROJECT_WORKFLOW_BRIDGE,
  type ProjectWorkflowBridge,
} from '../../workflows/ports/project-workflow-bridge.port.js';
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
import { collectMilestoneWaitingItems } from './project-scheme-milestone.helpers.js';
import { groupNodesByTreeNodeId, type SchemeProjectNodeLike } from './scheme-graph.helpers.js';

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
/** Максимум автопереходов вех на проект за одно окно (защита от DoS-зацикливания, #38). */
const MAX_AUTO_MILESTONE_DEPTH = 4;

@Injectable()
export class ProjectSchemeMilestoneService {
  constructor(
    private readonly projects: ProjectsRepository,
    private readonly nodes: ProjectNodesRepository,
    @Inject(TASK_ORIGIN_READER) private readonly taskOrigins: TaskOriginReader,
    @Inject(TASK_REF_READER) private readonly taskRefs: TaskRefReader,
    @Inject(WORKFLOW_ENGINE) private readonly engine: WorkflowEnginePort,
    @Optional() @Inject(PROCESS_CATALOG_READER) private readonly catalog?: ProcessCatalogReader,
    @Optional() @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields?: CustomFieldRegistry,
    @Optional()
    @Inject(PROJECT_WORKFLOW_BRIDGE)
    private readonly workflowBridge?: ProjectWorkflowBridge,
  ) {}

  /**
   * Проверяет готовность вехи и право обхода с причиной перед выполнением перехода проекта (#38 п.12).
   * Возвращает `true`, если веха была заблокирована и успешно обойдена руководством с причиной.
   */
  async assertCanExecuteTransition(
    tx: TransactionClient,
    project: ProjectRow,
    transitionId: string,
    user: AuthUser,
    body: { override?: boolean; reason?: string },
  ): Promise<boolean> {
    const evalRes = await this.evaluateMilestone(tx, project, transitionId);
    if (!evalRes || evalRes.waitingAll.length === 0) return false;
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
    return true;
  }

  /** Оценивает состояние вехи `transitionId` для проекта в транзакции. */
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

    const [allNodes, allTasks, defs] = await Promise.all([
      this.nodes.listByProject(project.id, tx),
      this.taskOrigins.projectSchemeTasks
        ? this.taskOrigins.projectSchemeTasks(project.id, tx)
        : Promise.resolve([]),
      this.customFields ? this.customFields.definitions({}, tx) : Promise.resolve([]),
    ]);
    const fieldIdByNumber = new Map(defs.map((d) => [d.number, d.id] as const));

    const projectValues =
      project.customFields !== null && typeof project.customFields === 'object'
        ? (project.customFields as Record<string, unknown>)
        : {};
    const nodesByTreeNodeId = groupNodesByTreeNodeId(allNodes);
    const nodesById = new Map<string, SchemeProjectNodeLike>(allNodes.map((n) => [n.id, n]));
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

    const { activeUnits, waitingAll } = collectMilestoneWaitingItems({
      scheme,
      incomingEdges,
      allNodes,
      allTasks,
      projectValues,
      nodesByTreeNodeId,
      nodesById,
      targetStageOrder,
      fieldIdByNumber,
    });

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
   * Исполняется строго в режиме `automation` без `PROJECT_MANAGE` (не обходит условия и не запускает
   * `by_button`-связи) и с защитой от циклических автопереходов.
   */
  async tryAutoApplyInTx(
    tx: TransactionClient,
    projectId: string,
    depth = 0,
  ): Promise<{ applied: boolean; transitionId?: string }> {
    if (depth >= MAX_AUTO_MILESTONE_DEPTH) return { applied: false };
    const project = await this.projects.findById(projectId, tx);
    if (!project || project.archivedAt !== null) return { applied: false };
    const scheme = projectSchemeOf(project.schemeJson);
    const autoMilestones = scheme.milestones.filter((m) => m.autoApply);
    if (autoMilestones.length === 0) return { applied: false };

    // Актор без `PROJECT_MANAGE`: движок в режиме `automation` не ставит `adminBypass` и не запускает `by_button`.
    const systemUser: AuthUser = {
      id: project.managerId,
      email: 'scheme@nodus.local',
      displayName: 'Схема проекта',
      permissions: [],
    };
    const available = await this.engine.available(tx, projectId, 'project', systemUser);
    const windowBucket = Math.floor(Date.now() / 60_000);
    for (const milestone of autoMilestones) {
      const tr = available.find((t) => t.id === milestone.transitionId);
      if (!tr) continue;
      // Если переход заблокирован сторонними гейтами — веха ждёт.
      if ((tr.blockedBy?.length ?? 0) > 0) continue;
      const evalRes = await this.evaluateMilestone(tx, project, milestone.transitionId);
      if (!evalRes?.ready) continue;
      // Анти-цикл: одна и та же авто-веха из одной и той же стадии не может бесконечно
      // перезапускаться в пределах одной минуты.
      if (this.workflowBridge?.recordSchemeRuleRun) {
        const recorded = await this.workflowBridge.recordSchemeRuleRun(tx, {
          workflowId: project.workflowId,
          ruleId: `scheme:milestone:${milestone.transitionId}`,
          ruleName: tr.name,
          recordKind: 'project',
          recordId: project.id,
          eventId: `milestone:${milestone.transitionId}:${project.stageId}:${windowBucket}`,
          status: 'succeeded',
        });
        if (!recorded) continue;
      }
      await this.engine.execute(
        tx,
        projectId,
        'project',
        systemUser,
        { transitionId: milestone.transitionId },
        { automation: { depth: depth + 1, runSteps: true } },
      );
      return { applied: true, transitionId: milestone.transitionId };
    }
    return { applied: false };
  }
}
