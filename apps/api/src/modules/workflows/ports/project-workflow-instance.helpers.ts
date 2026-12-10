import { randomUUID } from 'node:crypto';
import { Permission, type WorkflowDetail, type WorkflowDocument } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import type { FieldBindingTargetReader } from '../../projects/ports/field-binding-targets.port.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
import type { RegistryReader } from '../../registries/ports/registry-reader.port.js';
import {
  assertProjectEditorRegistryAccess,
  collectWorkflowRegistryRefs,
} from '../workflow/editor/publish-registry-checks.js';
import { documentOf } from '../workflow/editor/document-of.js';
import { WorkflowRepository } from '../workflow/workflow.repository.js';
import type { ProcessCatalogReader } from './process-catalog-reader.port.js';
import { remapBridgeJsonIds } from './project-workflow-bridge.helpers.js';
import {
  assertProjectInstanceWorkflowSafe,
  changedOrNewRulesForAccessCheck,
  mergePreservedOverrides,
  type InstanceWorkflowGuardOptions,
} from './project-workflow-instance-guard.helpers.js';

/** Итог сохранения экземплярного маршрута проекта (`PUT /projects/:id/scheme`). */
export interface SaveProjectInstanceWorkflowResult {
  version: number;
  stageIdMap: Map<string, string>;
  transitionIdMap: Map<string, string>;
  actionIdMap: Map<string, string>;
}

/** Читает полный `WorkflowDetail` экземплярного маршрута проекта (#38 п.15). */
export async function readProjectInstanceWorkflow(
  workflows: WorkflowRepository,
  workflowId: string,
  maskOverride: boolean,
  tx?: TransactionClient,
): Promise<WorkflowDetail | null> {
  const [meta, loaded] = await Promise.all([
    workflows.findMeta(workflowId, tx),
    workflows.load(workflowId, tx),
  ]);
  if (!meta) return null;
  const doc = documentOf(loaded, meta.layout, undefined, { maskOverride }, meta.rules);
  return {
    id: workflowId,
    typeIds: [],
    version: meta.version,
    publishedAt: meta.publishedAt?.toISOString() ?? null,
    publishedBy: null,
    document: doc,
    stageEntityCounts: {},
  };
}

/**
 * Пройденные статусы идущего проекта (#38 п.15): все `fromStageId` из `transition_records`
 * данного проекта, кроме текущего статуса (в котором проект стоит сейчас).
 */
export async function passedStageIdsOfProject(
  tx: TransactionClient,
  projectId: string,
  currentStageId: string,
): Promise<string[]> {
  const rows = await tx.transitionRecord.findMany({
    where: { entityKind: 'project', entityId: projectId },
    select: { fromStageId: true },
  });
  const set = new Set<string>();
  for (const row of rows) {
    if (row.fromStageId && row.fromStageId !== currentStageId) {
      set.add(row.fromStageId);
    }
  }
  return [...set];
}

/**
 * Сохраняет обновлённый документ экземплярного `Workflow` проекта (#38 п.15):
 * - берёт `FOR UPDATE` на строку `workflows`, проверяет владение `ownerId === projectId` и `baseVersion`;
 * - прогоняет `serverChecksOf`, `checkWorkflowDocument`, защиту `currentStageId`/`passedStageIds`,
 *   открытых раундов `press` и серверных политик `override`;
 * - перемаппивает временные id внутри `rules` переходов, действий и документа маршрута.
 */
export async function saveProjectInstanceWorkflow(
  tx: TransactionClient,
  workflows: WorkflowRepository,
  workflowId: string,
  doc: WorkflowDocument,
  opts: InstanceWorkflowGuardOptions,
): Promise<SaveProjectInstanceWorkflowResult> {
  await workflows.lockForUpdate(tx, workflowId);
  const [meta, loaded] = await Promise.all([
    workflows.findMeta(workflowId, tx),
    workflows.load(workflowId, tx),
  ]);
  if (!meta) throw DomainException.notFound('Project workflow not found');

  await assertProjectInstanceWorkflowSafe({ tx, meta, loaded, doc, opts });

  const existingStages = new Map(loaded.stages.map((s) => [s.id, s] as const));
  const passedSet = new Set(opts.passedStageIds);
  const incomingStageById = new Map(doc.stages.map((s) => [s.id, s] as const));
  const now = new Date();
  const stageIdMap = new Map<string, string>();
  const transitionIdMap = new Map<string, string>();
  const actionIdMap = new Map<string, string>();

  for (const stage of doc.stages) {
    stageIdMap.set(stage.id, existingStages.has(stage.id) ? stage.id : randomUUID());
  }
  const existingTransitions = new Map(loaded.transitions.map((t) => [t.id, t] as const));
  for (const tr of doc.transitions) {
    transitionIdMap.set(tr.id, existingTransitions.has(tr.id) ? tr.id : randomUUID());
  }
  const existingActions = new Map(loaded.actions.map((a) => [a.id, a] as const));
  for (const act of doc.actions ?? []) {
    actionIdMap.set(act.id, existingActions.has(act.id) ? act.id : randomUUID());
  }

  // 1. Создаём/обновляем/архивируем стадии.
  for (const stage of doc.stages) {
    const realId = stageIdMap.get(stage.id)!;
    if (existingStages.has(stage.id)) {
      if (passedSet.has(stage.id)) continue;
      await tx.workflowStage.update({
        where: { id: realId },
        data: {
          name: stage.name,
          color: stage.color,
          systemState: stage.systemState,
          outcome: stage.outcome ?? null,
          resultIssued: stage.resultIssued ?? false,
          readOnlyFields: (stage.readOnlyFields ?? []) as Prisma.InputJsonValue,
          isInitial: stage.isInitial,
          sortOrder: stage.sortOrder,
          archivedAt: null,
        },
      });
    } else {
      await tx.workflowStage.create({
        data: {
          id: realId,
          workflowId,
          code: null,
          name: stage.name,
          color: stage.color,
          systemState: stage.systemState,
          outcome: stage.outcome ?? null,
          resultIssued: stage.resultIssued ?? false,
          readOnlyFields: (stage.readOnlyFields ?? []) as Prisma.InputJsonValue,
          isInitial: stage.isInitial,
          sortOrder: stage.sortOrder,
        },
      });
    }
  }
  for (const oldStage of loaded.stages) {
    if (!incomingStageById.has(oldStage.id)) {
      await tx.workflowStage.update({
        where: { id: oldStage.id },
        data: { archivedAt: now, isInitial: false },
      });
    }
  }

  // 2. Создаём/обновляем/архивируем переходы с ремапом id внутри `rules` и защитой `override`.
  const incomingTransitionIds = new Set(doc.transitions.map((t) => t.id));
  for (const tr of doc.transitions) {
    const realId = transitionIdMap.get(tr.id)!;
    const fromStageId = tr.fromStageId === null ? null : stageIdMap.get(tr.fromStageId)!;
    const toStageId = stageIdMap.get(tr.toStageId)!;
    const prevTr = existingTransitions.get(tr.id);
    const mergedRules = mergePreservedOverrides(prevTr?.rules, tr.rules, opts.canManageWorkflows);
    const remappedRules = remapBridgeJsonIds(mergedRules, stageIdMap, transitionIdMap);
    const data = {
      name: tr.name,
      fromStageId,
      toStageId,
      display: tr.display,
      intent: tr.intent,
      sortOrder: tr.sortOrder,
      rules: remappedRules as Prisma.InputJsonValue,
      form: tr.form as unknown as Prisma.InputJsonValue,
      press: tr.press ? (tr.press as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
      archivedAt: null,
    };
    if (prevTr) {
      await tx.workflowTransition.update({ where: { id: realId }, data });
    } else {
      await tx.workflowTransition.create({ data: { id: realId, workflowId, code: null, ...data } });
    }
  }
  for (const oldTr of loaded.transitions) {
    if (!incomingTransitionIds.has(oldTr.id)) {
      await tx.workflowTransition.update({ where: { id: oldTr.id }, data: { archivedAt: now } });
    }
  }

  // 3. Создаём/обновляем/архивируем действия с ремапом id внутри `rules`.
  const incomingActionIds = new Set((doc.actions ?? []).map((a) => a.id));
  for (const act of doc.actions ?? []) {
    const realId = actionIdMap.get(act.id)!;
    const stageId = act.stageId === null ? null : stageIdMap.get(act.stageId)!;
    const prevAct = existingActions.get(act.id);
    const mergedRules = mergePreservedOverrides(prevAct?.rules, act.rules, opts.canManageWorkflows);
    const remappedRules = remapBridgeJsonIds(mergedRules, stageIdMap, transitionIdMap);
    const data = {
      name: act.name,
      stageId,
      display: act.display,
      intent: act.intent,
      sortOrder: act.sortOrder,
      rules: remappedRules as Prisma.InputJsonValue,
      form: act.form as unknown as Prisma.InputJsonValue,
      archivedAt: null,
    };
    if (prevAct) {
      await tx.workflowAction.update({ where: { id: realId }, data });
    } else {
      await tx.workflowAction.create({ data: { id: realId, workflowId, code: null, ...data } });
    }
  }
  for (const oldAct of loaded.actions) {
    if (!incomingActionIds.has(oldAct.id)) {
      await tx.workflowAction.update({ where: { id: oldAct.id }, data: { archivedAt: now } });
    }
  }

  // 4. Обновляем раскладку, правила (с ремапом id) и версию.
  const nextVersion = meta.version + 1;
  const remappedLayoutStages: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc.layout?.stages ?? {})) {
    const mapped = stageIdMap.get(k);
    if (mapped) remappedLayoutStages[mapped] = v;
  }
  const remappedLayoutTransitions: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc.layout?.transitions ?? {})) {
    const mapped = transitionIdMap.get(k);
    if (mapped) remappedLayoutTransitions[mapped] = v;
  }
  const remappedDocRules = remapBridgeJsonIds(doc.rules ?? [], stageIdMap, transitionIdMap);
  await tx.workflow.update({
    where: { id: workflowId },
    data: {
      version: nextVersion,
      publishedAt: now,
      layout: {
        stages: remappedLayoutStages,
        transitions: remappedLayoutTransitions,
      } as Prisma.InputJsonValue,
      rules: remappedDocRules as Prisma.InputJsonValue,
    },
  });

  return { version: nextVersion, stageIdMap, transitionIdMap, actionIdMap };
}

/** Выполняет проверку доступа к реестрам/правилам, грузит определения полей и сохраняет экземплярный маршрут. */
export async function saveProjectInstanceWorkflowWithAccess(
  deps: {
    workflows: WorkflowRepository;
    registries?: RegistryReader;
    customFields?: CustomFieldRegistry;
    nodeKinds?: FieldBindingTargetReader;
    catalog?: ProcessCatalogReader;
  },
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
): Promise<SaveProjectInstanceWorkflowResult> {
  const canManageWorkflows = actor.permissions.includes(Permission.WORKFLOW_MANAGE);
  const prevMeta = !canManageWorkflows ? await deps.workflows.findMeta(workflowId, tx) : null;
  const checkedRules = canManageWorkflows
    ? (doc.rules ?? [])
    : changedOrNewRulesForAccessCheck(prevMeta?.rules, doc.rules ?? [], actor.id);
  const refs = collectWorkflowRegistryRefs({
    transitions: doc.transitions as never,
    actions: (doc.actions ?? []) as never,
    rules: checkedRules as never,
  });
  await assertProjectEditorRegistryAccess(deps.registries, refs, actor, tx, {
    customFields: deps.customFields,
    nodeKinds: deps.nodeKinds,
    catalog: deps.catalog,
  });
  const customFieldDefinitions = deps.customFields
    ? await deps.customFields.definitions({}, tx)
    : undefined;
  return saveProjectInstanceWorkflow(tx, deps.workflows, workflowId, doc, {
    ...opts,
    canManageWorkflows,
    actorId: actor.id,
    customFieldDefinitions,
  });
}
