import type { Prisma } from '../../../generated/prisma/client.js';

/** Выборка строки задачи для DTO списка. Одна форма на все чтения — маппер
 *  не гадает о полях. Тип и стадия живут в модуле «Процессы» (ADR-0024):
 *  связи в Prisma сняты, DTO гидратируется read-портом `PROCESS_CATALOG_READER`. */
export function taskListInclude(_viewerId?: string) {
  void _viewerId;
  return {
    participants: { orderBy: { createdAt: 'asc' } },
  } satisfies Prisma.TaskInclude;
}

export type TaskListRow = Prisma.TaskGetPayload<{ include: ReturnType<typeof taskListInclude> }>;
