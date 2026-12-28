import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';

const ref = {
  select: {
    id: true,
    number: true,
    title: true,
    typeId: true,
    stageId: true,
    assigneeId: true,
    deadline: true,
  },
} as const;
/** Потолок выборки связей в карточке задачи (защита от неограниченного списка). */
const RELATIONS_LIST_LIMIT = 200;

/** Связи задач (`task_relations`): направленные пары (from → to, kind). */
@Injectable()
export class RelationsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Исходящие связи задачи — только к задачам из where видимости. */
  listOutgoing(taskId: string, visible: Prisma.TaskWhereInput) {
    return this.prisma.taskRelation.findMany({
      where: { fromTaskId: taskId, toTask: visible },
      include: { toTask: ref },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: RELATIONS_LIST_LIMIT,
    });
  }

  /** Входящие связи задачи — только от задач из where видимости. */
  listIncoming(taskId: string, visible: Prisma.TaskWhereInput) {
    return this.prisma.taskRelation.findMany({
      where: { toTaskId: taskId, fromTask: visible },
      include: { fromTask: ref },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: RELATIONS_LIST_LIMIT,
    });
  }

  /** Находит связь задачи (с любой стороны) внутри транзакции без удаления. */
  findOfTask(
    tx: TransactionClient,
    relationId: string,
    taskId: string,
  ): Promise<{ fromTaskId: string; toTaskId: string; kind: string } | null> {
    return tx.taskRelation.findFirst({
      where: { id: relationId, OR: [{ fromTaskId: taskId }, { toTaskId: taskId }] },
      select: { fromTaskId: true, toTaskId: true, kind: true },
    });
  }

  /** Сериализует проверку ацикличности направленных связей `blocks`/`precedes` на время tx. */
  async lockRelationsGraph(tx: TransactionClient): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('nodus:tasks:relations'))`;
  }

  /**
   * Проверяет, достижима ли задача `targetId` из `fromId` по ориентированным связям
   * порядка (`blocks`/`precedes`). Использует `UNION` (не `UNION ALL`) для обхода
   * за O(V + E) с защитой от уже существующих циклов.
   */
  async reachesByOrderKinds(
    tx: TransactionClient,
    fromId: string,
    targetId: string,
  ): Promise<boolean> {
    const rows = await tx.$queryRaw<{ task_id: string }[]>(Prisma.sql`
      WITH RECURSIVE reach(task_id) AS (
        SELECT to_task_id
          FROM task_relations
         WHERE from_task_id = ${fromId}::uuid
           AND kind IN ('blocks', 'precedes')
        UNION
        SELECT tr.to_task_id
          FROM task_relations tr
          JOIN reach r ON tr.from_task_id = r.task_id
         WHERE tr.kind IN ('blocks', 'precedes')
      )
      SELECT task_id FROM reach WHERE task_id = ${targetId}::uuid LIMIT 1`);
    return rows.length > 0;
  }

  /**
   * Атомарно создаёт связь через `ON CONFLICT DO NOTHING RETURNING id`.
   * Для симметричного `kind === 'relates'` также проверяет обратную пару
   * `(toTaskId, fromTaskId, 'relates')`, исключая двунаправленный дубль.
   * Возвращает `true`, если строка вставлена этим вызовом, `false` — если уже существовала.
   */
  async ensure(
    tx: TransactionClient,
    r: { fromTaskId: string; toTaskId: string; kind: string; createdBy: string },
  ): Promise<boolean> {
    if (r.kind === 'relates') {
      const reverse = await tx.taskRelation.findUnique({
        where: {
          fromTaskId_toTaskId_kind: {
            fromTaskId: r.toTaskId,
            toTaskId: r.fromTaskId,
            kind: 'relates',
          },
        },
        select: { id: true },
      });
      if (reverse) return false;
    }
    const id = randomUUID();
    const inserted = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
      INSERT INTO task_relations (id, from_task_id, to_task_id, kind, created_by)
      VALUES (${id}::uuid, ${r.fromTaskId}::uuid, ${r.toTaskId}::uuid, ${r.kind}, ${r.createdBy}::uuid)
      ON CONFLICT (from_task_id, to_task_id, kind) DO NOTHING
      RETURNING id`);
    return inserted.length > 0;
  }

  /** Снять связь, касающуюся задачи (с любой стороны); снятая — или null. */
  async removeOfTask(
    tx: TransactionClient,
    relationId: string,
    taskId: string,
  ): Promise<{ fromTaskId: string; toTaskId: string; kind: string } | null> {
    const where = { id: relationId, OR: [{ fromTaskId: taskId }, { toTaskId: taskId }] };
    const found = await tx.taskRelation.findFirst({
      where,
      select: { fromTaskId: true, toTaskId: true, kind: true },
    });
    if (!found) return null;
    const { count } = await tx.taskRelation.deleteMany({ where });
    return count > 0 ? found : null;
  }
}
