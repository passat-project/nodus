import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  Permission,
  projectSchemeOf,
  type AuthUser,
  type MilestoneWaitingItem,
  type WorkflowTransition,
} from '@nodus/contracts';

import { AutomationContext } from '../../../core/automation/automation-context.js';
import { withSavepoint } from '../../../core/database/savepoint.js';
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
import {
  collectMilestoneWaitingItems,
  decorateTransitionWithMilestone,
} from './project-scheme-milestone.helpers.js';
import { groupNodesByTreeNodeId } from './scheme-graph.helpers.js';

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
  /** Детерминированная подпись выполненных работ вехи (позволяет повторный проход после возврата и новых задач). */
  satisfiedSignature: string;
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

  /** Оценивает состояние вехи `transitionId` для проекта в транзакции. */
  async evaluateMilestone(
    tx: TransactionClient,
    project: ProjectRow,
    transitionId: string,
  ): Promise<MilestoneEvaluation | null> {
    const batch = await this.evaluateMilestonesBatch(tx, project, [transitionId]);
    return batch.get(transitionId) ?? null;
  }

  /** Пакетно оценивает состояние набора вех проекта за один проход предзагрузки контекста. */
  async evaluateMilestonesBatch(
    tx: TransactionClient,
    project: ProjectRow,
    transitionIds: readonly string[],
  ): Promise<Map<string, MilestoneEvaluation>> {
    const results = new Map<string, MilestoneEvaluation>();
    const uniqueIds = [...new Set(transitionIds)];
    if (uniqueIds.length === 0) return results;

    const scheme = projectSchemeOf(project.schemeJson);
    const pendingWithEdges: {
      transitionId: string;
      autoApply: boolean;
      incomingEdges: typeof scheme.edges;
    }[] = [];
    for (const transitionId of uniqueIds) {
      const milestone = scheme.milestones.find((m) => m.transitionId === transitionId);
      const incomingEdges = scheme.edges.filter(
        (e) =>
          e.enabled !== false &&
          e.target.kind === 'project_transition' &&
          e.target.transitionId === transitionId,
      );
      if (!milestone && incomingEdges.length === 0) continue;
      const autoApply = milestone?.autoApply ?? false;
      if (incomingEdges.length === 0) {
        results.set(transitionId, {
          transitionId,
          autoApply,
          allInactive: true,
          ready: false,
          waitingAll: [],
          satisfiedSignature: '',
        });
        continue;
      }
      pendingWithEdges.push({ transitionId, autoApply, incomingEdges });
    }
    if (pendingWithEdges.length === 0) return results;

    const [allNodes, allTasks, defs, firedRecordKeys] = await Promise.all([
      this.nodes.listByProject(project.id, tx),
      this.taskOrigins.projectSchemeTasks
        ? this.taskOrigins.projectSchemeTasks(project.id, tx)
        : Promise.resolve([]),
      this.customFields ? this.customFields.definitions({}, tx) : Promise.resolve([]),
      this.workflowBridge?.firedSchemeEdgeRecordKeys
        ? this.workflowBridge.firedSchemeEdgeRecordKeys(project.workflowId, tx)
        : Promise.resolve([]),
    ]);
    const fieldIdByNumber = new Map(defs.map((d) => [d.number, d.id] as const));
    const projectValues =
      project.customFields !== null && typeof project.customFields === 'object'
        ? (project.customFields as Record<string, unknown>)
        : {};
    const nodesByTreeNodeId = groupNodesByTreeNodeId(allNodes);
    const nodesById = new Map(allNodes.map((n) => [n.id, n] as const));
    const targetStageOrder = new Map<string, number>();
    const neededStageIds = [
      ...new Set(
        scheme.edges
          .map((e) => (e.source.kind === 'card' ? e.source.stageId : undefined))
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    if (neededStageIds.length > 0 && this.catalog) {
      const stages = await this.catalog.stagesByIds(neededStageIds, tx);
      for (const s of stages) targetStageOrder.set(s.id, s.sortOrder);
    }
    const firedSet = new Set(firedRecordKeys);

    for (const item of pendingWithEdges) {
      const { activeUnits, waitingAll, satisfiedSignature } = collectMilestoneWaitingItems({
        scheme,
        incomingEdges: item.incomingEdges,
        allNodes,
        allTasks,
        projectValues,
        nodesByTreeNodeId,
        nodesById,
        targetStageOrder,
        fieldIdByNumber,
        firedEdgeRecordKeys: firedSet,
      });
      const allInactive = activeUnits === 0;
      results.set(item.transitionId, {
        transitionId: item.transitionId,
        autoApply: item.autoApply,
        allInactive,
        ready: !allInactive && waitingAll.length === 0,
        waitingAll,
        satisfiedSignature,
      });
    }
    return results;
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
        return decorateTransitionWithMilestone({
          transition,
          evalRes,
          canOverride,
          user,
          taskRefs: this.taskRefs,
        });
      }),
    );
  }

  /**
   * Проверяет все авто-вехи текущего статуса проекта и автоматически применяет первую готовую (#38 п.12).
   * Не фильтрует переходы пользовательским `canShow` (ADR-0065 п.8: веха зависит от статуса проекта
   * и выполненных связей, а не прав нажатия кнопки); исполняется в режиме `automation` без `PROJECT_MANAGE`.
   * При бизнес-отказе сторонних гейтов (`DomainException`) транзакция не откатывается — пишется `skipped`.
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

    const wfDetail = this.workflowBridge?.getProjectInstanceWorkflow
      ? await this.workflowBridge.getProjectInstanceWorkflow(project.workflowId, false, tx)
      : null;
    if (!wfDetail) return { applied: false };

    const systemUser: AuthUser = {
      id: project.managerId,
      email: 'scheme@nodus.local',
      displayName: 'Схема проекта',
      permissions: [],
    };
    for (const milestone of autoMilestones) {
      const tr = wfDetail.document.transitions.find((t) => t.id === milestone.transitionId);
      if (!tr) continue;
      // Переход должен выходить из текущего статуса проекта (или быть глобальным на другую стадию),
      // без коллективного согласования (`press`) и без обязательной формы ввода.
      const fromMatches =
        tr.fromStageId === project.stageId ||
        (tr.fromStageId === null && tr.toStageId !== project.stageId);
      if (!fromMatches || tr.press !== null || tr.form?.enabled) continue;

      const evalRes = await this.evaluateMilestone(tx, project, milestone.transitionId);
      if (!evalRes?.ready) continue;

      const ruleId = `scheme:milestone:${milestone.transitionId}`;
      // Подпись выполненных задач в ключе защищает от зацикливания на том же наборе работ,
      // но разрешает повторное авто-срабатывание вехи после возврата проекта и новых выпусков/папок.
      const eventKey = `milestone:${milestone.transitionId}:${project.stageId}:${evalRes.satisfiedSignature}`;
      if (
        this.workflowBridge?.hasSchemeRuleRun &&
        (await this.workflowBridge.hasSchemeRuleRun(project.workflowId, ruleId, eventKey, tx))
      ) {
        continue;
      }

      try {
        // Изолируем выполнение автоперехода вехи в `SAVEPOINT` и передаём растущий `via.chain`
        // через `AutomationContext.run`, чтобы цикл «авто-веха ↔ правило/триггер» гарантированно останавливался.
        const nextChain = Math.min(depth + 1, 10);
        await withSavepoint(tx, 'scheme_milestone', () =>
          AutomationContext.run(
            {
              kind: 'rule',
              ruleId: milestone.transitionId,
              ruleName: tr.name,
              sourceKind: 'project',
              sourceId: projectId,
              cascade: true,
              chain: nextChain,
            },
            () =>
              this.engine.execute(
                tx,
                projectId,
                'project',
                systemUser,
                { transitionId: milestone.transitionId },
                { automation: { depth: depth + 1, runSteps: true, chain: nextChain } },
              ),
          ),
        );
      } catch (err) {
        if (err instanceof DomainException) {
          await this.workflowBridge?.recordSchemeRuleRun?.(tx, {
            workflowId: project.workflowId,
            ruleId,
            ruleName: tr.name,
            recordKind: 'project',
            recordId: project.id,
            eventId: `skip:${eventKey}`,
            status: 'skipped',
            reason: err.code,
          });
          continue;
        }
        throw err;
      }

      await this.workflowBridge?.recordSchemeRuleRun?.(tx, {
        workflowId: project.workflowId,
        ruleId,
        ruleName: tr.name,
        recordKind: 'project',
        recordId: project.id,
        eventId: eventKey,
        status: 'succeeded',
      });
      return { applied: true, transitionId: milestone.transitionId };
    }
    return { applied: false };
  }
}
