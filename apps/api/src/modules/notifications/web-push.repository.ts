import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../core/database/prisma.service.js';

/** Потолок одновременно сохранённых push-устройств на одного сотрудника (защита от замусоривания). */
const MAX_SUBSCRIPTIONS_PER_USER = 20;

export interface PushSubscriptionRecord {
  id: string;
  userId: string;
  sessionId: string | null;
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Репозиторий таблицы `push_subscriptions` (#1283, patterns.md):
 * единственная точка доступа к подпискам Web Push через Prisma.
 */
@Injectable()
export class WebPushRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Сохраняет или обновляет подписку по `endpoint` и атомарно подрезает хвост сверх лимита
   * в одной транзакции (исключает гонку при конкурентных регистрациях устройств).
   * Если на том же устройстве вошёл другой сотрудник, `endpoint` перепривязывается к нему,
   * чтобы уведомления прежнего владельца больше не приходили на это устройство.
   */
  async upsert(
    userId: string,
    input: {
      endpoint: string;
      p256dh: string;
      auth: string;
      userAgent: string | null;
      sessionId?: string | null;
    },
  ): Promise<PushSubscriptionRecord> {
    const sessionId = input.sessionId ?? null;
    return this.prisma.$transaction(async (tx) => {
      const saved = await tx.pushSubscription.upsert({
        where: { endpoint: input.endpoint },
        create: {
          userId,
          sessionId,
          endpoint: input.endpoint,
          p256dh: input.p256dh,
          auth: input.auth,
          userAgent: input.userAgent,
        },
        update: {
          userId,
          sessionId,
          p256dh: input.p256dh,
          auth: input.auth,
          userAgent: input.userAgent,
        },
      });

      const overflow = await tx.pushSubscription.findMany({
        where: { userId },
        orderBy: { updatedAt: 'desc' },
        skip: MAX_SUBSCRIPTIONS_PER_USER,
        select: { id: true },
      });
      if (overflow.length > 0) {
        await tx.pushSubscription.deleteMany({
          where: { id: { in: overflow.map((row) => row.id) } },
        });
      }
      return saved;
    });
  }

  /** Удаляет подписку устройства строго у её владельца по `endpoint` (IDOR-защита). */
  async deleteByEndpoint(userId: string, endpoint: string): Promise<number> {
    const res = await this.prisma.pushSubscription.deleteMany({
      where: { userId, endpoint },
    });
    return res.count;
  }

  /** Удаляет подписку устройства строго у её владельца по `id` (удалённый отзыв потерянного устройства). */
  async deleteById(userId: string, id: string): Promise<number> {
    const res = await this.prisma.pushSubscription.deleteMany({
      where: { id, userId },
    });
    return res.count;
  }

  /** Удаляет ВСЕ push-подписки сотрудника (деактивация, `logout-all`, смена/сброс пароля). */
  async deleteAllByUserId(userId: string): Promise<number> {
    const res = await this.prisma.pushSubscription.deleteMany({
      where: { userId },
    });
    return res.count;
  }

  /** Удаляет push-подписки конкретной сессии сотрудника. */
  async deleteBySessionId(userId: string, sessionId: string): Promise<number> {
    const res = await this.prisma.pushSubscription.deleteMany({
      where: { userId, sessionId },
    });
    return res.count;
  }

  /** Удаляет push-подписки для набора сессий (и опционально legacy-подписки с `sessionId = null`). */
  async deleteBySessionIds(
    userId: string,
    sessionIds: readonly string[],
    includeLegacyNull: boolean,
  ): Promise<number> {
    const unique = [...new Set(sessionIds.filter(Boolean))];
    if (unique.length === 0 && !includeLegacyNull) return 0;
    const orConditions: Array<{ sessionId: { in: string[] } | null }> = [];
    if (unique.length > 0) orConditions.push({ sessionId: { in: unique } });
    if (includeLegacyNull) orConditions.push({ sessionId: null });
    const res = await this.prisma.pushSubscription.deleteMany({
      where: { userId, OR: orConditions },
    });
    return res.count;
  }

  /** Удаляет протухшие/отозванные подписки (`404`/`410` от APNs/FCM) по списку id. */
  async deleteByIds(ids: string[]): Promise<number> {
    if (ids.length === 0) return 0;
    const res = await this.prisma.pushSubscription.deleteMany({
      where: { id: { in: ids } },
    });
    return res.count;
  }

  /** Все активные push-подписки пользователя (от свежих к старым). */
  async listByUserId(userId: string): Promise<PushSubscriptionRecord[]> {
    return this.prisma.pushSubscription.findMany({
      where: { userId },
      orderBy: { updatedAt: 'desc' },
    });
  }

  /**
   * Возвращает множество `userId` из переданного списка, у которых есть хотя бы одна
   * активная push-подписка (#1439). Используется для пакетного предфильтра перед постановкой
   * задач в `WebPushQueue`, чтобы массовые чаты не порождали N+1 холостых BullMQ-джобов.
   */
  async findSubscribedUserIds(userIds: readonly string[]): Promise<Set<string>> {
    const unique = Array.from(new Set(userIds.filter(Boolean)));
    if (unique.length === 0) return new Set();
    const rows = await this.prisma.pushSubscription.findMany({
      where: { userId: { in: unique } },
      select: { userId: true },
      distinct: ['userId'],
    });
    return new Set(rows.map((row) => row.userId));
  }
}
