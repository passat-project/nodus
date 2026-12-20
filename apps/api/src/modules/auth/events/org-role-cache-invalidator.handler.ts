import { randomUUID } from 'node:crypto';
import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { DIRECTORY_EVENTS, type DomainEventHandler } from '@nodus/contracts';
import type { Redis } from 'ioredis';

import { invalidateAllOrgRoleCaches } from '../../../core/ports/org-role-cache.js';
import { duplicateRedisClient } from '../../../core/redis/redis-connection.js';
import { REDIS_CLIENT } from '../../../core/redis/redis.module.js';

/** Канал Redis Pub/Sub для межпроцессной инвалидации `org-role-cache` на всех репликах API (W17-28). */
export const ORG_ROLE_CACHE_INVALIDATE_CHANNEL = 'nodus:org-role-cache:invalidate';

/**
 * Подписчик событий оргструктуры и ролей (#1431, #1706 W17-28): мгновенно сбрасывает
 * 30-секундный in-process кэш `OrgStructureProvider` / `RoleMembershipProvider`
 * при любых изменениях подразделений, должностных связей, статусов и прав и
 * рассылает сигнал инвалидации через Redis Pub/Sub остальным репликам API.
 */
@Injectable()
export class OrgRoleCacheInvalidatorHandler
  implements DomainEventHandler, OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(OrgRoleCacheInvalidatorHandler.name);
  private readonly instanceId = randomUUID();
  private subClient: Redis | null = null;

  static readonly eventTypes = [
    DIRECTORY_EVENTS.USER_CREATED,
    DIRECTORY_EVENTS.USER_UPDATED,
    DIRECTORY_EVENTS.USER_DEACTIVATED,
    DIRECTORY_EVENTS.USER_ACTIVATED,
    DIRECTORY_EVENTS.USER_DELETED,
    DIRECTORY_EVENTS.INVITATION_ACCEPTED,
    DIRECTORY_EVENTS.DEPARTMENT_CREATED,
    DIRECTORY_EVENTS.DEPARTMENT_UPDATED,
    DIRECTORY_EVENTS.DEPARTMENT_DELETED,
    DIRECTORY_EVENTS.ROLE_DELETED,
    DIRECTORY_EVENTS.ROLE_PERMISSIONS_CHANGED,
    DIRECTORY_EVENTS.ROLE_MEMBERS_CHANGED,
    DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED,
  ] as const;

  constructor(@Optional() @Inject(REDIS_CLIENT) private readonly redis?: Redis) {}

  /** Подписывается на канал межпроцессной инвалидации кэша ролей при старте приложения. */
  async onModuleInit(): Promise<void> {
    if (!this.redis || typeof this.redis.duplicate !== 'function') return;
    try {
      const sub = duplicateRedisClient(this.redis, 'api:org-role-cache-sub');
      this.subClient = sub;
      sub.on('message', (channel: string, senderId: string) => {
        if (channel !== ORG_ROLE_CACHE_INVALIDATE_CHANNEL) return;
        // Свой собственный сигнал игнорируем: локальная инвалидация уже выполнена синхронно.
        if (senderId === this.instanceId) return;
        invalidateAllOrgRoleCaches();
      });
      await sub.subscribe(ORG_ROLE_CACHE_INVALIDATE_CHANNEL);
    } catch (error) {
      this.logger.warn(
        `Не удалось подписаться на Redis Pub/Sub канал инвалидации org-role-cache: ${error instanceof Error ? error.message : String(error)}`,
      );
      this.cleanupSubClient();
    }
  }

  /** Отписывается и закрывает дубликат Redis-клиента при завершении работы. */
  onModuleDestroy(): void {
    this.cleanupSubClient();
  }

  async handle(): Promise<void> {
    invalidateAllOrgRoleCaches();
    if (!this.redis || typeof this.redis.publish !== 'function') return;
    try {
      await this.redis.publish(ORG_ROLE_CACHE_INVALIDATE_CHANNEL, this.instanceId);
    } catch (error) {
      this.logger.warn(
        `Сбой публикации инвалидации org-role-cache в Redis: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private cleanupSubClient(): void {
    if (!this.subClient) return;
    const sub = this.subClient;
    this.subClient = null;
    try {
      sub.removeAllListeners('message');
      sub.disconnect();
    } catch {
      // Не мешаем штатному shutdown приложения при обрыве Redis.
    }
  }
}
