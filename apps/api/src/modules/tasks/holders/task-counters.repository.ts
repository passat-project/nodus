import { Injectable } from '@nestjs/common';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';

/**
 * SQL-счётчик задач «Мои действия» для значка в левой рейке (#438):
 * считает ровно по тому же `visibleTasksSql` + `task_action_holders`, что и
 * список/канбан в режиме `mode=my_actions` — цифра на значке всегда 1:1 с
 * количеством карточек на экране.
 */
@Injectable()
export class TaskCountersRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Количество видимых пользователю задач, ожидающих его действия прямо сейчас. */
  async countActionRequired(visibleSql: Prisma.Sql, userId: string): Promise<number> {
    const rows = await this.prisma.$queryRaw<{ count: number }[]>`
      SELECT COUNT(*)::int AS count
      FROM tasks t
      WHERE (${visibleSql})
        AND EXISTS (
          SELECT 1 FROM task_action_holders h
          WHERE h.task_id = t.id AND h.user_id = ${userId}::uuid
        )`;
    return rows[0]?.count ?? 0;
  }
}
