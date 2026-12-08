import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Optional, forwardRef } from '@nestjs/common';
import { type ProjectStage, type WorkflowDetail, type WorkflowDocument } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import {
  FIELD_BINDING_TARGET_READER,
  type FieldBindingTargetReader,
} from '../../projects/ports/field-binding-targets.port.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
import {
  REGISTRY_READER,
  type RegistryReader,
} from '../../registries/ports/registry-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from './process-catalog-reader.port.js';
import {
  assertProjectEditorRegistryAccess,
  collectWorkflowRegistryRefs,
} from '../workflow/editor/publish-registry-checks.js';
import { WorkflowRepository } from '../workflow/workflow.repository.js';
import {
  buildSimpleProjectWorkflowSeed,
  remapBridgeJsonIds,
  remapBridgeLayout,
  remapBridgeRules,
  toBridgeStageDto,
} from './project-workflow-bridge.helpers.js';
import {
  passedStageIdsOfProject,
  readProjectInstanceWorkflow,
  saveProjectInstanceWorkflowWithAccess,
} from './project-workflow-instance.helpers.js';
import {
  buildProjectStagesCatalog,
  expandStageIdsBySourceInDb,
  firedSchemeEdgeIdsInDb,
  firedSchemeEdgeRecordKeysInDb,
  hasSchemeRuleRunInDb,
  orderStageIdsWithCopiesInDb,
  recordSchemeRuleRunInDb,
} from './project-workflow-runs.helpers.js';
import type {
  CopiedProjectWorkflow,
  CopyProjectWorkflowOptions,
  ProjectTypeWorkflowRef,
  ProjectWorkflowBridge,
  ProjectWorkflowStage,
  SchemeRuleRunWrite,
} from './project-workflow-bridge.port.js';

/**
 * Реализация моста `PROJECT_WORKFLOW_BRIDGE` (#856): все чтения и записи
 * таблиц `workflows` / `workflow_stages` / `workflow_transitions` /
 * `workflow_actions` для модуля проектов живут внутри модуля `workflows` (I3).
 */
@Injectable()
export class ProjectWorkflowBridgeProvider implements ProjectWorkflowBridge {
  constructor(
    private readonly workflows: WorkflowRepository,
    @Optional() private readonly prisma?: PrismaService,
    @Optional()
    @Inject(forwardRef(() => REGISTRY_READER))
    private readonly registries?: RegistryReader,
    @Optional()
    @Inject(forwardRef(() => CUSTOM_FIELD_REGISTRY))
    private readonly customFields?: CustomFieldRegistry,
    @Optional()
    @Inject(FIELD_BINDING_TARGET_READER)
    private readonly nodeKinds?: FieldBindingTargetReader,
    @Optional()
    @Inject(forwardRef(() => PROCESS_CATALOG_READER))
    private readonly catalog?: ProcessCatalogReader,
  ) {}

  async createSimpleProjectWorkflow(
    tx: TransactionClient,
    name: string,
  ): Promise<{ workflowId: string; initialStageId: string }> {
    const workflowId = randomUUID();
    const seed = buildSimpleProjectWorkflowSeed(workflowId, name, new Date());
    await tx.workflow.create({ data: seed.workflow });
    await tx.workflowStage.createMany({ data: seed.stages });
    await tx.workflowTransition.createMany({ data: seed.transitions });
    return { workflowId, initialStageId: seed.activeStageId };
  }

  async copyProjectWorkflow(
    tx: TransactionClient,
    sourceWorkflowId: string,
    name: string,
    actor?: ProjectActor,
    opts?: CopyProjectWorkflowOptions,
  ): Promise<CopiedProjectWorkflow> {
    const [meta, loaded] = await Promise.all([
      this.workflows.findMeta(sourceWorkflowId, tx),
      this.workflows.load(sourceWorkflowId, tx),
    ]);
    if (!meta || loaded.stages.length === 0) {
      const simple = await this.createSimpleProjectWorkflow(tx, name);
      return {
        ...simple,
        stageIdMap: new Map(),
        transitionIdMap: new Map(),
        actionIdMap: new Map(),
      };
    }
    // Защита от эскалации `project.setup.manage`: нельзя скопировать маршрут с триггерами
    // `registry_row_*` или шагами/выборками по закрытому реестру без `workflow.manage`.
    if (actor) {
      const refs = collectWorkflowRegistryRefs({
        transitions: loaded.transitions as never,
        actions: loaded.actions as never,
        rules: (Array.isArray(meta.rules) ? meta.rules : []) as never,
      });
      await assertProjectEditorRegistryAccess(this.registries, refs, actor, tx, {
        customFields: this.customFields,
        nodeKinds: this.nodeKinds,
        catalog: this.catalog,
      });
    }

    const now = new Date();
    const workflowId = randomUUID();
    const stageIdMap = new Map<string, string>();
    const transitionIdMap = new Map<string, string>();
    const actionIdMap = new Map<string, string>();

    for (const stage of loaded.stages) stageIdMap.set(stage.id, randomUUID());
    for (const transition of loaded.transitions) transitionIdMap.set(transition.id, randomUUID());
    for (const action of loaded.actions) actionIdMap.set(action.id, randomUUID());

    const remappedLayout = remapBridgeLayout(meta.layout, stageIdMap, transitionIdMap);
    const remappedRules = remapBridgeRules(meta.rules, stageIdMap, transitionIdMap);

    await tx.workflow.create({
      data: {
        id: workflowId,
        code: null,
        name: opts?.ownerId ? 'project-instance' : name,
        kind: 'project',
        ownerId: opts?.ownerId ?? null,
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
        sourceStageId: opts?.trackSourceStages ? stage.id : null,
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
        data: loaded.transitions.map((t) => ({
          id: transitionIdMap.get(t.id)!,
          workflowId,
          code: null,
          name: t.name,
          fromStageId: t.fromStageId === null ? null : (stageIdMap.get(t.fromStageId) ?? null),
          toStageId: stageIdMap.get(t.toStageId)!,
          display: t.display,
          intent: t.intent,
          sortOrder: t.sortOrder,
          rules: remapBridgeJsonIds(t.rules, stageIdMap, transitionIdMap) as Prisma.InputJsonValue,
          form: (t.form ?? {}) as unknown as Prisma.InputJsonValue,
          press: t.press == null ? Prisma.DbNull : (t.press as unknown as Prisma.InputJsonValue),
        })),
      });
    }

    if (loaded.actions.length > 0) {
      await tx.workflowAction.createMany({
        data: loaded.actions.map((a) => ({
          id: actionIdMap.get(a.id)!,
          workflowId,
          code: null,
          name: a.name,
          stageId: a.stageId === null ? null : (stageIdMap.get(a.stageId) ?? null),
          display: a.display,
          intent: a.intent ?? 'service',
          sortOrder: a.sortOrder,
          rules: remapBridgeJsonIds(a.rules, stageIdMap, transitionIdMap) as Prisma.InputJsonValue,
          form: a.form as unknown as Prisma.InputJsonValue,
        })),
      });
    }

    const initialSource = loaded.stages.find((stage) => stage.isInitial) ?? loaded.stages[0]!;
    return {
      workflowId,
      initialStageId: stageIdMap.get(initialSource.id)!,
      stageIdMap,
      transitionIdMap,
      actionIdMap,
    };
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
    const workflowIds = [...new Set(projectTypes.map((type) => type.workflowId))];
    const rows = await this.workflows.findStagesOfWorkflows(workflowIds, tx);
    return buildProjectStagesCatalog(projectTypes, rows);
  }

  expandStageIdsBySource(stageIds: readonly string[], tx?: TransactionClient): Promise<string[]> {
    const db = tx ?? this.prisma;
    if (!db) return Promise.resolve([...stageIds]);
    return expandStageIdsBySourceInDb(db, stageIds);
  }

  async orderedStageIdsWithCopies(
    projectTypes: readonly ProjectTypeWorkflowRef[],
    tx?: TransactionClient,
  ): Promise<string[]> {
    const catalog = await this.stagesCatalog(projectTypes, tx);
    const baseIds = catalog.map((stage) => stage.id);
    const db = tx ?? this.prisma;
    return db ? orderStageIdsWithCopiesInDb(db, baseIds) : baseIds;
  }

  getProjectInstanceWorkflow(
    workflowId: string,
    maskOverride: boolean,
    tx?: TransactionClient,
  ): Promise<WorkflowDetail | null> {
    return readProjectInstanceWorkflow(this.workflows, workflowId, maskOverride, tx);
  }

  saveProjectInstanceWorkflow(
    tx: TransactionClient,
    workflowId: string,
    doc: WorkflowDocument,
    actor: ProjectActor,
    opts: {
      projectId: string;
      baseVersion: number;
      passedStageIds: readonly string[];
      currentStageId: string;
      canManageProject?: boolean;
    },
  ) {
    return saveProjectInstanceWorkflowWithAccess(
      {
        workflows: this.workflows,
        registries: this.registries,
        customFields: this.customFields,
        nodeKinds: this.nodeKinds,
        catalog: this.catalog,
      },
      tx,
      workflowId,
      doc,
      actor,
      opts,
    );
  }

  passedStageIdsOfProject(tx: TransactionClient, projectId: string, currentStageId: string) {
    return passedStageIdsOfProject(tx, projectId, currentStageId);
  }

  firedSchemeEdgeIds(workflowId: string, tx?: TransactionClient) {
    const db = tx ?? this.prisma;
    return db ? firedSchemeEdgeIdsInDb(db, workflowId) : Promise.resolve([]);
  }

  firedSchemeEdgeRecordKeys(workflowId: string, tx?: TransactionClient) {
    const db = tx ?? this.prisma;
    return db ? firedSchemeEdgeRecordKeysInDb(db, workflowId) : Promise.resolve([]);
  }

  hasSchemeRuleRun(workflowId: string, ruleId: string, eventKey: string, tx?: TransactionClient) {
    const db = tx ?? this.prisma;
    return db ? hasSchemeRuleRunInDb(db, workflowId, ruleId, eventKey) : Promise.resolve(false);
  }

  recordSchemeRuleRun(tx: TransactionClient, run: SchemeRuleRunWrite) {
    return recordSchemeRuleRunInDb(tx, run);
  }
}
