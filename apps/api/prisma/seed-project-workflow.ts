import { randomUUID } from 'node:crypto';

import { Prisma, type PrismaClient } from '../src/generated/prisma/client.js';

/**
 * Идемпотентно создаёт или возвращает личную копию маршрута (`workflows.owner_id = projectId`)
 * для проектов, засеваемых Prisma-сидом (ADR-0065 п. 6: у каждого проекта своя схема и маршрут).
 */
export async function ensureProjectWorkflowCopy(
  prisma: PrismaClient,
  projectId: string,
  templateWorkflowId: string,
  adminId: string,
): Promise<{ workflowId: string; initialStageId: string; systemState: string } | null> {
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
      return { workflowId: existing.id, initialStageId: stage.id, systemState: stage.systemState };
    }
  }

  const [stages, transitions, actions] = await Promise.all([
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
  if (stages.length === 0) return null;

  const newWorkflowId = randomUUID();
  const stageMap = new Map<string, string>();
  for (const s of stages) stageMap.set(s.id, randomUUID());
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
    },
  });

  await prisma.workflowStage.createMany({
    data: stages.map((s) => ({
      id: stageMap.get(s.id)!,
      workflowId: newWorkflowId,
      sourceStageId: s.id,
      code: s.code,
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

  if (transitions.length > 0) {
    await prisma.workflowTransition.createMany({
      data: transitions.map((t) => ({
        id: randomUUID(),
        workflowId: newWorkflowId,
        code: t.code,
        name: t.name,
        fromStageId: t.fromStageId ? (stageMap.get(t.fromStageId) ?? null) : null,
        toStageId: stageMap.get(t.toStageId) ?? stageMap.values().next().value!,
        display: t.display,
        intent: t.intent,
        sortOrder: t.sortOrder,
        rules: (t.rules ?? {}) as Prisma.InputJsonValue,
        form: (t.form ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        press: (t.press ?? Prisma.JsonNull) as Prisma.InputJsonValue,
      })),
    });
  }

  if (actions.length > 0) {
    await prisma.workflowAction.createMany({
      data: actions.map((a) => ({
        id: randomUUID(),
        workflowId: newWorkflowId,
        code: a.code,
        name: a.name,
        stageId: a.stageId ? (stageMap.get(a.stageId) ?? null) : null,
        display: a.display,
        intent: a.intent,
        sortOrder: a.sortOrder,
        rules: (a.rules ?? {}) as Prisma.InputJsonValue,
        form: (a.form ?? Prisma.JsonNull) as Prisma.InputJsonValue,
      })),
    });
  }

  const initialSrc = stages.find((s) => s.isInitial) ?? stages[0]!;
  return {
    workflowId: newWorkflowId,
    initialStageId: stageMap.get(initialSrc.id)!,
    systemState: initialSrc.systemState,
  };
}
