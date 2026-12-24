import { randomUUID } from 'node:crypto';
import {
  DEFAULT_TRANSITION_FORM,
  type StageColor,
  type StageOutcome,
  type TaskSystemState,
} from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { WorkflowRepository } from '../workflow/workflow.repository.js';
import type {
  CopyProjectWorkflowOptions,
  ProjectWorkflowStage,
} from './project-workflow-bridge.port.js';

/** Правило доступа по умолчанию для простого маршрута проекта: руководитель и помощники. */
const DEFAULT_PROJECT_TRANSITION_RULES = {
  conditions: [{ kind: 'role_in', roles: ['manager', 'assistant'] }],
  validators: [],
  steps: [],
} as const;

/** Минимальная строка таблицы `workflow_stages` для маппинга в DTO моста проектов. */
export interface BridgeStageRow {
  id: string;
  workflowId: string;
  name: string;
  color: string;
  sortOrder: number;
  systemState: string;
  outcome: string | null;
  isInitial: boolean;
}

/** Приводит строку `workflow_stages` к структуре `ProjectWorkflowStage`. */
export function toBridgeStageDto(row: BridgeStageRow): ProjectWorkflowStage {
  return {
    id: row.id,
    workflowId: row.workflowId,
    name: row.name,
    color: row.color as StageColor,
    sortOrder: row.sortOrder,
    systemState: row.systemState as TaskSystemState,
    outcome: (row.outcome as StageOutcome | null) ?? null,
    isInitial: row.isInitial,
  };
}

/** Перемаппинг координат холста при копировании маршрута проекта (#856). */
export function remapBridgeLayout(
  raw: unknown,
  stageIdMap: ReadonlyMap<string, string>,
  transitionIdMap: ReadonlyMap<string, string>,
): Record<string, unknown> {
  if (!raw || typeof raw !== 'object') return {};
  const layout = raw as { stages?: Record<string, unknown>; transitions?: Record<string, unknown> };
  const stages: Record<string, unknown> = {};
  for (const [oldId, point] of Object.entries(layout.stages ?? {})) {
    const nextId = stageIdMap.get(oldId);
    if (nextId) stages[nextId] = point;
  }
  const transitions: Record<string, unknown> = {};
  for (const [oldId, edge] of Object.entries(layout.transitions ?? {})) {
    const nextId = transitionIdMap.get(oldId);
    if (nextId) transitions[nextId] = edge;
  }
  return { stages, transitions };
}

/**
 * Рекурсивно перемаппивает ссылки `stageId`, `stageIds` и `transitionId` внутри
 * JSON-структур правил, шагов и условий при копировании маршрута проекта (#856).
 */
export function remapBridgeJsonIds(
  raw: unknown,
  stageIdMap: ReadonlyMap<string, string>,
  transitionIdMap: ReadonlyMap<string, string>,
): unknown {
  if (Array.isArray(raw)) {
    return raw.map((item) => remapBridgeJsonIds(item, stageIdMap, transitionIdMap));
  }
  if (!raw || typeof raw !== 'object') return raw;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if ((key === 'stageId' || key === 'toStageId') && typeof value === 'string') {
      out[key] = stageIdMap.get(value) ?? value;
    } else if (key === 'transitionId' && typeof value === 'string') {
      out[key] = transitionIdMap.get(value) ?? value;
    } else if (key === 'stageIds' && Array.isArray(value)) {
      out[key] = value.map((item) =>
        typeof item === 'string' ? (stageIdMap.get(item) ?? item) : item,
      );
    } else {
      out[key] = remapBridgeJsonIds(value, stageIdMap, transitionIdMap);
    }
  }
  return out;
}

/** Перемаппинг правил (`id`, `event.stageId`, `conditions`, `steps`) при копировании маршрута проекта (#856). */
export function remapBridgeRules(
  raw: unknown,
  stageIdMap: ReadonlyMap<string, string>,
  transitionIdMap: ReadonlyMap<string, string> = new Map(),
): unknown[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => {
    if (!item || typeof item !== 'object') return item;
    const remapped = remapBridgeJsonIds(item, stageIdMap, transitionIdMap) as Record<
      string,
      unknown
    >;
    return { ...remapped, id: randomUUID() };
  });
}

/** Собирает стартовый набор записей для простого маршрута проекта («Действует» → «Завершён», #856). */
export function buildSimpleProjectWorkflowSeed(workflowId: string, name: string, now: Date) {
  const activeStageId = randomUUID();
  const closedStageId = randomUUID();
  return {
    activeStageId,
    workflow: {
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
    stages: [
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
    transitions: [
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
  };
}

/** Создаёт копию маршрута проекта, его стадий, переходов и действий с перемапленными id. */
export async function insertCopiedProjectWorkflowRecords(params: {
  tx: TransactionClient;
  workflowId: string;
  name: string;
  now: Date;
  opts?: CopyProjectWorkflowOptions;
  meta: NonNullable<Awaited<ReturnType<WorkflowRepository['findMeta']>>>;
  loaded: Awaited<ReturnType<WorkflowRepository['load']>>;
  stageIdMap: ReadonlyMap<string, string>;
  transitionIdMap: ReadonlyMap<string, string>;
  actionIdMap: ReadonlyMap<string, string>;
}): Promise<void> {
  const {
    tx,
    workflowId,
    name,
    now,
    opts,
    meta,
    loaded,
    stageIdMap,
    transitionIdMap,
    actionIdMap,
  } = params;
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
}
