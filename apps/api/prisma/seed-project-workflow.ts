import { randomUUID } from 'node:crypto';

import { Prisma, type PrismaClient } from '../src/generated/prisma/client.js';
import {
  remapBridgeJsonIds,
  remapBridgeLayout,
  remapBridgeRules,
} from '../src/modules/workflows/ports/project-workflow-bridge.helpers.js';

/** Результат создания/поиска личной копии маршрута проекта для Prisma-сида. */
export interface SeededProjectWorkflowCopy {
  workflowId: string;
  initialStageId: string;
  systemState: string;
  stageIdMap: Map<string, string>;
  transitionIdMap: Map<string, string>;
  actionIdMap: Map<string, string>;
}

/**
 * Идемпотентно создаёт или возвращает личную копию маршрута (`workflows.owner_id = projectId`)
 * для проектов, засеваемых Prisma-сидом (ADR-0065 п. 6: полная копия стадий, переходов,
 * действий, раскладки, правил и коллективного согласования `press` с ремаппингом id).
 */
export async function ensureProjectWorkflowCopy(
  prisma: PrismaClient,
  projectId: string,
  templateWorkflowId: string,
  adminId: string,
): Promise<SeededProjectWorkflowCopy | null> {
  const existing = await prisma.workflow.findFirst({
    where: { ownerId: projectId, kind: 'project' },
    select: { id: true },
  });
  if (existing) {
    const stage = await prisma.workflowStage.findFirst({
      where: { workflowId: existing.id, archivedAt: null },
      orderBy: [{ isInitial: 'desc' }, { sortOrder: 'asc' }],
      select: { id: true, systemState: true },
    });
    if (stage) {
      return {
        workflowId: existing.id,
        initialStageId: stage.id,
        systemState: stage.systemState,
        stageIdMap: new Map(),
        transitionIdMap: new Map(),
        actionIdMap: new Map(),
      };
    }
  }

  const [sourceWf, stages, transitions, actions] = await Promise.all([
    prisma.workflow.findUnique({
      where: { id: templateWorkflowId },
      select: { layout: true, rules: true },
    }),
    prisma.workflowStage.findMany({
      where: { workflowId: templateWorkflowId, archivedAt: null },
      orderBy: [{ sortOrder: 'asc' }],
    }),
    prisma.workflowTransition.findMany({
      where: { workflowId: templateWorkflowId, archivedAt: null },
      orderBy: [{ sortOrder: 'asc' }],
    }),
    prisma.workflowAction.findMany({
      where: { workflowId: templateWorkflowId, archivedAt: null },
      orderBy: [{ sortOrder: 'asc' }],
    }),
  ]);
  if (!sourceWf || stages.length === 0) return null;

  const newWorkflowId = randomUUID();
  const stageIdMap = new Map<string, string>();
  for (const s of stages) stageIdMap.set(s.id, randomUUID());

  // Пропускаем переходы и действия, ссылающиеся на архивные стадии (как `copyProjectWorkflow`).
  const liveTransitions = transitions.filter(
    (t) => stageIdMap.has(t.toStageId) && (t.fromStageId === null || stageIdMap.has(t.fromStageId)),
  );
  const liveActions = actions.filter((a) => a.stageId === null || stageIdMap.has(a.stageId));

  const transitionIdMap = new Map<string, string>();
  for (const t of liveTransitions) transitionIdMap.set(t.id, randomUUID());
  const actionIdMap = new Map<string, string>();
  for (const a of liveActions) actionIdMap.set(a.id, randomUUID());

  const now = new Date();
  await prisma.workflow.create({
    data: {
      id: newWorkflowId,
      code: null,
      name: 'project-instance',
      kind: 'project',
      ownerId: projectId,
      isSystem: false,
      version: 1,
      publishedAt: now,
      publishedById: adminId,
      customizedAt: null,
      catalogRevision: 0,
      layout: remapBridgeLayout(
        sourceWf.layout,
        stageIdMap,
        transitionIdMap,
      ) as Prisma.InputJsonValue,
      rules: remapBridgeRules(sourceWf.rules, stageIdMap, transitionIdMap) as Prisma.InputJsonValue,
    },
  });

  await prisma.workflowStage.createMany({
    data: stages.map((s) => ({
      id: stageIdMap.get(s.id)!,
      workflowId: newWorkflowId,
      sourceStageId: s.id,
      code: null,
      name: s.name,
      color: s.color,
      sortOrder: s.sortOrder,
      systemState: s.systemState,
      outcome: s.outcome,
      resultIssued: s.resultIssued,
      readOnlyFields: (s.readOnlyFields ?? []) as Prisma.InputJsonValue,
      isInitial: s.isInitial,
    })),
  });

  if (liveTransitions.length > 0) {
    await prisma.workflowTransition.createMany({
      data: liveTransitions.map((t) => ({
        id: transitionIdMap.get(t.id)!,
        workflowId: newWorkflowId,
        code: null,
        name: t.name,
        fromStageId: t.fromStageId === null ? null : stageIdMap.get(t.fromStageId)!,
        toStageId: stageIdMap.get(t.toStageId)!,
        display: t.display,
        intent: t.intent,
        sortOrder: t.sortOrder,
        rules: remapBridgeJsonIds(
          t.rules ?? {},
          stageIdMap,
          transitionIdMap,
        ) as Prisma.InputJsonValue,
        form: (t.form ?? {}) as Prisma.InputJsonValue,
        press: t.press == null ? Prisma.DbNull : (t.press as Prisma.InputJsonValue),
      })),
    });
  }

  if (liveActions.length > 0) {
    await prisma.workflowAction.createMany({
      data: liveActions.map((a) => ({
        id: actionIdMap.get(a.id)!,
        workflowId: newWorkflowId,
        code: null,
        name: a.name,
        stageId: a.stageId === null ? null : stageIdMap.get(a.stageId)!,
        display: a.display,
        intent: a.intent,
        sortOrder: a.sortOrder,
        rules: remapBridgeJsonIds(
          a.rules ?? {},
          stageIdMap,
          transitionIdMap,
        ) as Prisma.InputJsonValue,
        form: (a.form ?? {}) as Prisma.InputJsonValue,
      })),
    });
  }

  const initialSrc = stages.find((s) => s.isInitial) ?? stages[0]!;
  return {
    workflowId: newWorkflowId,
    initialStageId: stageIdMap.get(initialSrc.id)!,
    systemState: initialSrc.systemState,
    stageIdMap,
    transitionIdMap,
    actionIdMap,
  };
}
