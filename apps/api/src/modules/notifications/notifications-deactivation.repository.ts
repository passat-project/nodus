import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';

/**
 * Остановка срочных повторов при увольнении сотрудника (#1786).
 * Вынесено из `NotificationsRepository` отдельным репозиторием по правилу I5.
 */
@Injectable()
export class NotificationsDeactivationRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Проставляет repeats_stopped_at всем открытым срочным уведомлениям
   * пользователя и возвращает их id для снятия отложенных заданий из BullMQ.
   */
  async stopUrgentRepeatsForUser(userId: string, tx?: TransactionClient): Promise<string[]> {
    const client = tx ?? this.prisma;
    const rows = await client.$queryRaw<{ id: string }[]>(Prisma.sql`
      UPDATE notifications SET repeats_stopped_at = now()
      WHERE user_id = ${userId}::uuid
        AND priority = 'urgent'
        AND ack_at IS NULL
        AND read_at IS NULL
        AND repeats_stopped_at IS NULL
      RETURNING id
    `);
    return rows.map((r) => r.id);
  }
}
