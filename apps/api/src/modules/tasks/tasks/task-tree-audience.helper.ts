import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/** Живые прямые подзадачи с участниками — для эмиссии `task.updated` при удалении родителя (#1452). */
export function queryChildrenWithParticipants(tx: TransactionClient, parentId: string) {
  return tx.task.findMany({
    where: { parentId, deletedAt: null },
    select: {
      id: true,
      number: true,
      creatorId: true,
      assigneeId: true,
      participants: { select: { userId: true } },
    },
  });
}

/** Участники живой родительской задачи для обезличенного WS-сигнала родителя (#1452). */
export async function queryParentAudienceIds(
  tx: TransactionClient,
  parentId: string | null | undefined,
): Promise<string[]> {
  if (!parentId) return [];
  const parent = await tx.task.findFirst({
    where: { id: parentId, deletedAt: null },
    select: {
      creatorId: true,
      assigneeId: true,
      participants: { select: { userId: true } },
    },
  });
  if (!parent) return [];
  return [
    ...new Set([parent.creatorId, parent.assigneeId, ...parent.participants.map((p) => p.userId)]),
  ];
}
