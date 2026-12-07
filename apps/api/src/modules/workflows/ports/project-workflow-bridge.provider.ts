import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Optional, forwardRef } from '@nestjs/common';
import {
  DEFAULT_TRANSITION_FORM,
  type ProjectStage,
  type StageColor,
  type StageOutcome,
  type TaskSystemState,
} from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
import {
  REGISTRY_READER,
  type RegistryReader,
} from '../../registries/ports/registry-reader.port.js';
import {
  assertProjectEditorRegistryAccess,
  collectWorkflowRegistryRefs,
} from '../workflow/editor/publish-registry-checks.js';
import { WorkflowRepository } from '../workflow/workflow.repository.js';
import {
  remapBridgeJsonIds,
  remapBridgeLayout,
  remapBridgeRules,
  toBridgeStageDto,
} from './project-workflow-bridge.helpers.js';
import type {
  ProjectTypeWorkflowRef,
  ProjectWorkflowBridge,
  ProjectWorkflowStage,
} from './project-workflow-bridge.port.js';

/** Правило доступа по умолчанию для простого маршрута проекта: руководитель и помощники. */
const DEFAULT_PROJECT_TRANSITION_RULES = {
  conditions: [{ kind: 'role_in', roles: ['manager', 'assistant'] }],
  validators: [],
  steps: [],
} as const;

/**
 * Реализация моста `PROJECT_WORKFLOW_BRIDGE` (#856): все чтения и записи
 * таблиц `workflows` / `workflow_stages` / `workflow_transitions` /
 * `workflow_actions` для модуля проектов живут внутри модуля `workflows` (I3).
 */
@Injectable()
export class ProjectWorkflowBridgeProvider implements ProjectWorkflowBridge {
  constructor(
    private readonly workflows: WorkflowRepository,
    @Optional()
    @Inject(forwardRef(() => REGISTRY_READER))
    private readonly registries?: RegistryReader,
  ) {}

  async createSimpleProjectWorkflow(
    tx: TransactionClient,
    name: string,
  ): Promise<{ workflowId: string; initialStageId: string }> {
    const now = new Date();
    const workflowId = randomUUID();
    const activeStageId = randomUUID();
    const closedStageId = randomUUID();

    await tx.workflow.create({
      data: {
        id: workflowId,
        code: null,
        name,
        kind: 'project',
        isSystem: false,
        isTemplate: false,
        version: 1,
        publishedAt: now,
        catalogRevision: 0,
        layout: {},
        rules: [],
      },
    });

    await tx.workflowStage.createMany({
      data: [
        {
          id: activeStageId,
          workflowId,
          code: null,
          name: 'Действует',
          color: 'info',
          sortOrder: 0,
          systemState: 'active',
          outcome: null,
          resultIssued: false,
          isInitial: true,
        },
        {
          id: closedStageId,
          workflowId,
          code: null,
          name: 'Завершён',
          color: 'success',
          sortOrder: 1,
          systemState: 'closed',
          outcome: 'success',
          resultIssued: false,
          isInitial: false,
        },
      ],
    });

    await tx.workflowTransition.createMany({
      data: [
        {
          id: randomUUID(),
          workflowId,
          code: null,
          name: 'Завершить',
          fromStageId: activeStageId,
          toStageId: closedStageId,
          display: 'primary',
          intent: 'action',
          sortOrder: 0,
          rules: DEFAULT_PROJECT_TRANSITION_RULES as unknown as Prisma.InputJsonValue,
          form: DEFAULT_TRANSITION_FORM as unknown as Prisma.InputJsonValue,
        },
        {
          id: randomUUID(),
          workflowId,
          code: null,
          name: 'Вернуть в работу',
          fromStageId: closedStageId,
          toStageId: activeStageId,
          display: 'button',
          intent: 'service',
          sortOrder: 0,
          rules: DEFAULT_PROJECT_TRANSITION_RULES as unknown as Prisma.InputJsonValue,
          form: DEFAULT_TRANSITION_FORM as unknown as Prisma.InputJsonValue,
        },
      ],
    });

    return { workflowId, initialStageId: activeStageId };
  }

  async copyProjectWorkflow(
    tx: TransactionClient,
    sourceWorkflowId: string,
    name: string,
    actor?: ProjectActor,
  ): Promise<{ workflowId: string; initialStageId: string }> {
    const [meta, loaded] = await Promise.all([
      this.workflows.findMeta(sourceWorkflowId, tx),
      this.workflows.load(sourceWorkflowId, tx),
    ]);
    if (!meta || loaded.stages.length === 0) {
      return this.createSimpleProjectWorkflow(tx, name);
    }
    // Защита от эскалации `project.setup.manage`: нельзя скопировать маршрут с триггерами
    // `registry_row_*` или шагами/выборками по закрытому реестру без `workflow.manage`.
    if (actor) {
      const refs = collectWorkflowRegistryRefs({
        transitions: loaded.transitions as never,
        actions: loaded.actions as never,
        rules: (Array.isArray(meta.rules) ? meta.rules : []) as never,
      });
      await assertProjectEditorRegistryAccess(this.registries, refs, actor, tx);
    }

    const now = new Date();
    const workflowId = randomUUID();
    const stageIdMap = new Map<string, string>();
    const transitionIdMap = new Map<string, string>();

    for (const stage of loaded.stages) {
      stageIdMap.set(stage.id, randomUUID());
    }
    for (const transition of loaded.transitions) {
      transitionIdMap.set(transition.id, randomUUID());
    }

    const remappedLayout = remapBridgeLayout(meta.layout, stageIdMap, transitionIdMap);
    const remappedRules = remapBridgeRules(meta.rules, stageIdMap, transitionIdMap);

    await tx.workflow.create({
      data: {
        id: workflowId,
        code: null,
        name,
        kind: 'project',
        isSystem: false,
        isTemplate: false,
        version: 1,
        publishedAt: now,
        catalogRevision: 0,
        layout: remappedLayout as Prisma.InputJsonValue,
        rules: remappedRules as Prisma.InputJsonValue,
      },
    });

    await tx.workflowStage.createMany({
      data: loaded.stages.map((stage) => ({
        id: stageIdMap.get(stage.id)!,
        workflowId,
        code: null,
        name: stage.name,
        color: stage.color,
        sortOrder: stage.sortOrder,
        systemState: stage.systemState,
        outcome: stage.outcome,
        resultIssued: stage.resultIssued,
        readOnlyFields: stage.readOnlyFields as unknown as Prisma.InputJsonValue,
        isInitial: stage.isInitial,
      })),
    });

    if (loaded.transitions.length > 0) {
      await tx.workflowTransition.createMany({
        data: loaded.transitions.map((transition) => ({
          id: transitionIdMap.get(transition.id)!,
          workflowId,
          code: null,
          name: transition.name,
          fromStageId:
            transition.fromStageId === null
              ? null
              : (stageIdMap.get(transition.fromStageId) ?? null),
          toStageId: stageIdMap.get(transition.toStageId)!,
          display: transition.display,
          intent: transition.intent,
          sortOrder: transition.sortOrder,
          rules: remapBridgeJsonIds(
            transition.rules,
            stageIdMap,
            transitionIdMap,
          ) as Prisma.InputJsonValue,
          form: transition.form as unknown as Prisma.InputJsonValue,
          press: Prisma.DbNull,
        })),
      });
    }

    if (loaded.actions.length > 0) {
      await tx.workflowAction.createMany({
        data: loaded.actions.map((action) => ({
          id: randomUUID(),
          workflowId,
          code: null,
          name: action.name,
          stageId: action.stageId === null ? null : (stageIdMap.get(action.stageId) ?? null),
          display: action.display,
          intent: action.intent ?? 'service',
          sortOrder: action.sortOrder,
          rules: remapBridgeJsonIds(
            action.rules,
            stageIdMap,
            transitionIdMap,
          ) as Prisma.InputJsonValue,
          form: action.form as unknown as Prisma.InputJsonValue,
        })),
      });
    }

    const initialSource = loaded.stages.find((stage) => stage.isInitial) ?? loaded.stages[0]!;
    return { workflowId, initialStageId: stageIdMap.get(initialSource.id)! };
  }

  async initialStageOf(workflowId: string, tx?: TransactionClient): Promise<ProjectWorkflowStage> {
    const stages = await this.workflows.findStages(workflowId, tx);
    const initial = stages.find((stage) => stage.isInitial) ?? stages[0];
    if (!initial) {
      throw DomainException.notFound('Initial project workflow stage not found');
    }
    return toBridgeStageDto(initial);
  }

  async findStage(stageId: string, tx?: TransactionClient): Promise<ProjectWorkflowStage | null> {
    const row = await this.workflows.findStageById(stageId, tx);
    return row ? toBridgeStageDto(row) : null;
  }

  async stagesByIds(
    ids: readonly string[],
    tx?: TransactionClient,
  ): Promise<Map<string, ProjectWorkflowStage>> {
    const rows = await this.workflows.stagesByIds(ids, tx);
    return new Map(rows.map((row) => [row.id, toBridgeStageDto(row)] as const));
  }

  async stagesCatalog(
    projectTypes: readonly ProjectTypeWorkflowRef[],
    tx?: TransactionClient,
  ): Promise<ProjectStage[]> {
    if (projectTypes.length === 0) return [];
    const byWorkflow = new Map<string, ProjectTypeWorkflowRef[]>();
    for (const type of projectTypes) {
      const list = byWorkflow.get(type.workflowId) ?? [];
      list.push(type);
      byWorkflow.set(type.workflowId, list);
    }
    const rows = await this.workflows.findStagesOfWorkflows([...byWorkflow.keys()], tx);
    const result: ProjectStage[] = [];
    for (const row of rows) {
      const owners = byWorkflow.get(row.workflowId) ?? [];
      for (const owner of owners) {
        result.push({
          id: row.id,
          name: row.name,
          order: row.sortOrder,
          systemState: row.systemState as TaskSystemState,
          color: row.color as StageColor,
          ...(row.outcome ? { outcome: row.outcome as StageOutcome } : {}),
          typeId: owner.id,
          typeName: owner.name,
        });
      }
    }
    // Детерминированный порядок: сначала sortOrder, затем имя стадии по русской локали.
    return result.sort(
      (a, b) =>
        a.order - b.order ||
        a.name.localeCompare(b.name, 'ru') ||
        (a.typeName ?? '').localeCompare(b.typeName ?? '', 'ru'),
    );
  }
}
