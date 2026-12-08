import { randomUUID } from 'node:crypto';
import { ErrorCode, type WorkflowDetail, type WorkflowDocument } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { documentOf } from '../workflow/editor/document-of.js';
import { WorkflowRepository } from '../workflow/workflow.repository.js';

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
 * - проверяет оптимистичную блокировку `baseVersion`;
 * - запрещает удалять или менять имя/состояние/итог пройденных стадий и удалять текущую (409 `PROJECT_SCHEME_PASSED_LOCKED`);
 * - сохраняет изменения стадий, переходов, действий, раскладки и правил в той же транзакции.
 */
export async function saveProjectInstanceWorkflow(
  tx: TransactionClient,
  workflows: WorkflowRepository,
  workflowId: string,
  doc: WorkflowDocument,
  opts: {
    baseVersion?: number;
    passedStageIds: readonly string[];
    currentStageId: string;
  },
): Promise<SaveProjectInstanceWorkflowResult> {
  const [meta, loaded] = await Promise.all([
    workflows.findMeta(workflowId, tx),
    workflows.load(workflowId, tx),
  ]);
  if (!meta) throw DomainException.notFound('Project workflow not found');
  if (opts.baseVersion !== undefined && meta.version !== opts.baseVersion) {
    throw new DomainException(
      ErrorCode.WORKFLOW_VERSION_CONFLICT,
      'Project workflow version conflict',
      { expected: opts.baseVersion, actual: meta.version },
      409,
    );
  }

  const existingStages = new Map(loaded.stages.map((s) => [s.id, s] as const));
  const passedSet = new Set(opts.passedStageIds);
  const incomingStageById = new Map(doc.stages.map((s) => [s.id, s] as const));

  // Текущую стадию нельзя удалить.
  if (!incomingStageById.has(opts.currentStageId)) {
    throw new DomainException(
      ErrorCode.PROJECT_SCHEME_PASSED_LOCKED,
      'Current project stage cannot be removed',
      { stageId: opts.currentStageId },
      409,
    );
  }
  // Пройденные стадии нельзя удалять или изменять их ключевые свойства.
  for (const passedId of passedSet) {
    const prev = existingStages.get(passedId);
    if (!prev) continue;
    const next = incomingStageById.get(passedId);
    if (
      !next ||
      next.name !== prev.name ||
      next.systemState !== prev.systemState ||
      (next.outcome ?? null) !== (prev.outcome ?? null)
    ) {
      throw new DomainException(
        ErrorCode.PROJECT_SCHEME_PASSED_LOCKED,
        'Passed project stage cannot be edited or removed',
        { stageId: passedId },
        409,
      );
    }
  }

  const now = new Date();
  const stageIdMap = new Map<string, string>();
  const transitionIdMap = new Map<string, string>();
  const actionIdMap = new Map<string, string>();

  for (const stage of doc.stages) {
    const realId = existingStages.has(stage.id) ? stage.id : randomUUID();
    stageIdMap.set(stage.id, realId);
  }
  const existingTransitions = new Map(loaded.transitions.map((t) => [t.id, t] as const));
  for (const tr of doc.transitions) {
    const realId = existingTransitions.has(tr.id) ? tr.id : randomUUID();
    transitionIdMap.set(tr.id, realId);
  }
  const existingActions = new Map(loaded.actions.map((a) => [a.id, a] as const));
  for (const act of doc.actions ?? []) {
    const realId = existingActions.has(act.id) ? act.id : randomUUID();
    actionIdMap.set(act.id, realId);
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

  // 2. Создаём/обновляем/архивируем переходы.
  const incomingTransitionIds = new Set(doc.transitions.map((t) => t.id));
  for (const tr of doc.transitions) {
    const realId = transitionIdMap.get(tr.id)!;
    const fromStageId = tr.fromStageId === null ? null : (stageIdMap.get(tr.fromStageId) ?? null);
    const toStageId = stageIdMap.get(tr.toStageId)!;
    const data = {
      name: tr.name,
      fromStageId,
      toStageId,
      display: tr.display,
      intent: tr.intent,
      sortOrder: tr.sortOrder,
      rules: tr.rules as unknown as Prisma.InputJsonValue,
      form: tr.form as unknown as Prisma.InputJsonValue,
      press: tr.press ? (tr.press as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
      archivedAt: null,
    };
    if (existingTransitions.has(tr.id)) {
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

  // 3. Создаём/обновляем/архивируем действия.
  const incomingActionIds = new Set((doc.actions ?? []).map((a) => a.id));
  for (const act of doc.actions ?? []) {
    const realId = actionIdMap.get(act.id)!;
    const stageId = act.stageId === null ? null : (stageIdMap.get(act.stageId) ?? null);
    const data = {
      name: act.name,
      stageId,
      display: act.display,
      intent: act.intent,
      sortOrder: act.sortOrder,
      rules: act.rules as unknown as Prisma.InputJsonValue,
      form: act.form as unknown as Prisma.InputJsonValue,
      archivedAt: null,
    };
    if (existingActions.has(act.id)) {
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

  // 4. Обновляем раскладку, правила и версию.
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
  await tx.workflow.update({
    where: { id: workflowId },
    data: {
      version: nextVersion,
      publishedAt: now,
      layout: {
        stages: remappedLayoutStages,
        transitions: remappedLayoutTransitions,
      } as Prisma.InputJsonValue,
      rules: (doc.rules ?? []) as unknown as Prisma.InputJsonValue,
    },
  });

  return { version: nextVersion, stageIdMap, transitionIdMap, actionIdMap };
}
