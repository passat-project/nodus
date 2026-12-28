import { statesOfPhase } from '@nodus/contracts';
import { Prisma } from '../../../generated/prisma/client.js';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/** Минимальный срез задачи для атомарного захвата флага уведомления о сроке (#1676). */
export interface DeadlineScanClaimTarget {
  id: string;
  deadline: Date | null;
  assigneeId: string;
}

/**
 * Просроченные живые задачи фазы open без уведомления (частичный индекс
 * `tasks_overdue_scan_idx`), старейший срок первым. Сданная работа
 * («Утверждение») и итог не просрочены (ADR-0020, дополнение 2).
 */
export function queryOverdueToNotify(tx: TransactionClient, now: Date, limit: number) {
  return tx.task.findMany({
    where: {
      deletedAt: null,
      overdueNotifiedAt: null,
      deadline: { lt: now },
      systemState: { in: statesOfPhase('open') },
    },
    include: { participants: true },
    orderBy: [{ deadline: 'asc' }, { id: 'asc' }],
    take: limit,
  });
}

/** SQL-список открытых состояний для сырых UPDATE захвата меток. */
function openStatesSql() {
  return Prisma.join(
    statesOfPhase('open').map((state) => Prisma.sql`${state}::text`),
    ', ',
  );
}

/**
 * Проставляет метку отправки уведомления о просрочке по id задачи.
 *
 * Пишем сырым SQL без колонки `updated_at`: техническая метка сканера не
 * является активностью задачи и не должна пересортировывать канбан/список (#1902).
 * Prisma `@updatedAt` проставляется клиентом на каждый `update`/`updateMany`,
 * поэтому ORM-обновление здесь не подходит.
 */
export async function updateOverdueNotified(
  tx: TransactionClient,
  id: string,
  at: Date,
): Promise<void> {
  await tx.$executeRaw(Prisma.sql`
    UPDATE tasks
       SET overdue_notified_at = ${at}::timestamptz
     WHERE id = ${id}::uuid`);
}

/**
 * Атомарный захват задачи на отправку `task.overdue` (#1676):
 * исключает TOCTOU между выборкой и чанками записи (перенос срока, смена
 * ответственного, сдача «На утверждении» или перекрытие проходов).
 * Сырой UPDATE не трогает `updated_at` (#1902), условия WHERE сохранены
 * эквивалентом прежнему `updateMany`.
 */
export async function claimOverdueTaskNotified(
  tx: TransactionClient,
  task: DeadlineScanClaimTarget,
  at: Date,
): Promise<boolean> {
  if (!task.deadline) return false;
  const res = await tx.$executeRaw(Prisma.sql`
    UPDATE tasks
       SET overdue_notified_at = ${at}::timestamptz
     WHERE id = ${task.id}::uuid
       AND deleted_at IS NULL
       AND overdue_notified_at IS NULL
       AND deadline = ${task.deadline}::timestamptz
       AND assignee_id = ${task.assigneeId}::uuid
       AND system_state IN (${openStatesSql()})`);
  return res === 1;
}

/**
 * Перечитывает актуальные строки с участниками внутри транзакции чанка сканера (#1676):
 * гарантирует свежие `projectId`, `creatorId`, `title` и `participants` после `claim*`.
 */
export function queryTasksByIdsWithParticipants(tx: TransactionClient, ids: readonly string[]) {
  if (ids.length === 0) return Promise.resolve([]);
  return tx.task.findMany({
    where: { id: { in: [...ids] }, deletedAt: null },
    include: { participants: true },
  });
}

/**
 * Живые открытые задачи фазы open со сроком в окне `(now, soonEnd]` без
 * напоминания «скоро срок» (частичный индекс `tasks_deadline_soon_scan_idx`, #1676).
 */
export function queryDeadlineSoonToNotify(
  tx: TransactionClient,
  now: Date,
  soonEnd: Date,
  limit: number,
) {
  return tx.task.findMany({
    where: {
      deletedAt: null,
      deadlineSoonNotifiedAt: null,
      overdueNotifiedAt: null,
      deadline: { gt: now, lte: soonEnd },
      systemState: { in: statesOfPhase('open') },
    },
    include: { participants: true },
    orderBy: [{ deadline: 'asc' }, { id: 'asc' }],
    take: limit,
  });
}

/**
 * Атомарный захват задачи на отправку `task.deadline_soon` (#1676):
 * исключает TOCTOU при параллельном переносе срока, смене ответственного,
 * сдаче «На утверждении» или перекрытии двух проходов сканера.
 * Сырой UPDATE не трогает `updated_at` (#1902).
 */
export async function claimDeadlineSoonTaskNotified(
  tx: TransactionClient,
  task: DeadlineScanClaimTarget,
  at: Date,
): Promise<boolean> {
  // Срок уже наступил/прошёл между выборкой и захватом — задачу обработает ветка просрочки.
  if (!task.deadline || task.deadline <= at) return false;
  const res = await tx.$executeRaw(Prisma.sql`
    UPDATE tasks
       SET deadline_soon_notified_at = ${at}::timestamptz
     WHERE id = ${task.id}::uuid
       AND deleted_at IS NULL
       AND deadline_soon_notified_at IS NULL
       AND overdue_notified_at IS NULL
       AND deadline = ${task.deadline}::timestamptz
       AND assignee_id = ${task.assigneeId}::uuid
       AND system_state IN (${openStatesSql()})`);
  return res === 1;
}
