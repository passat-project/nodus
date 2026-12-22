import { TASK_EVENTS } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { EventBus } from '../../../core/events/event-bus.js';

/**
 * Атомарно подключает участника проекта наблюдателем к открытой неконфиденциальной
 * задаче под блокировкой `FOR UPDATE` и публикует `task.participants_changed` (#456, #1711).
 */
export async function joinTaskAsObserverTx(
  tx: TransactionClient,
  eventBus: EventBus | undefined,
  taskId: string,
  actorId: string,
  restrictedTypeIds: ReadonlySet<string>,
): Promise<'joined' | 'already_member' | 'forbidden'> {
  const [locked] = await tx.$queryRaw<
    {
      number: number;
      title: string;
      project_id: string | null;
      type_id: string;
      creator_id: string;
      assignee_id: string;
      confidential: boolean;
      system_state: string;
      deleted_at: Date | null;
    }[]
  >(Prisma.sql`
    SELECT number, title, project_id, type_id, creator_id, assignee_id,
           confidential, system_state, deleted_at
    FROM tasks WHERE id = ${taskId}::uuid FOR UPDATE
  `);
  if (
    !locked ||
    locked.deleted_at !== null ||
    locked.confidential ||
    restrictedTypeIds.has(locked.type_id)
  ) {
    return 'forbidden';
  }
  const participants = await tx.taskParticipant.findMany({
    where: { taskId },
    select: { userId: true },
  });
  const existing = participants.some((p) => p.userId === actorId);
  if (locked.creator_id === actorId || locked.assignee_id === actorId || existing) {
    return 'already_member';
  }
  if (locked.system_state === 'closed') return 'forbidden';
  await tx.taskParticipant.upsert({
    where: { taskId_userId: { taskId, userId: actorId } },
    create: { taskId, userId: actorId, role: 'observer', muted: false },
    update: {},
  });
  if (eventBus) {
    const audience = [
      ...new Set([
        locked.creator_id,
        locked.assignee_id,
        ...participants.map((p) => p.userId),
        actorId,
      ]),
    ];
    await eventBus.emit(
      tx,
      TASK_EVENTS.PARTICIPANTS_CHANGED,
      {
        taskId,
        number: locked.number,
        title: locked.title,
        projectId: locked.project_id,
        audience,
        added: [{ userId: actorId, role: 'observer' as const }],
        removed: [],
      },
      { actorId, aggregateType: 'task', aggregateId: taskId },
    );
  }
  return 'joined';
}
