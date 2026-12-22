import { randomUUID } from 'node:crypto';
import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { Redis } from 'ioredis';

import { DashboardQueryEngineService } from '../dashboard/dashboard-query-engine.service.js';
import { runRedisCommand } from '../redis/redis-command.js';
import { duplicateRedisClient } from '../redis/redis-connection.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';
import { FeatureFlagRepository } from './feature-flag.repository.js';

/** Короткий TTL кэша: тумблер применяется за секунды, без пересборки (I10). */
const CACHE_TTL_MS = 5_000;

/** Канал Redis Pub/Sub для межпроцессной синхронизации кэша фичефлагов между репликами API. */
export const FEATURE_FLAG_CACHE_INVALIDATE_CHANNEL = 'nodus:feature-flag-cache:invalidate';

interface CacheEntry {
  enabled: boolean;
  expiresAt: number;
}

/**
 * Фичефлаги (I10): не-ядровые модули отключаемы без пересборки.
 * Неизвестный флаг считается выключенным (безопасный дефолт).
 * Переключение флага синхронно сбрасывает локальный кэш, кэш BI-виджетов и
 * рассылает сигнал инвалидации остальным репликам API через Redis Pub/Sub.
 */
@Injectable()
export class FeatureFlagService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FeatureFlagService.name);
  private readonly instanceId = randomUUID();
  private readonly cache = new Map<string, CacheEntry>();
  /** Монотонный счётчик инвалидаций: не даёт устаревшему in-flight чтению перезаписать кэш после сброса. */
  private epoch = 0;
  private subClient: Redis | null = null;
  private destroyed = false;
  private hasConnectedOnce = false;

  constructor(
    private readonly repository: FeatureFlagRepository,
    @Optional() @Inject(REDIS_CLIENT) private readonly redis?: Redis,
    @Optional() private readonly dashboardEngine?: DashboardQueryEngineService,
  ) {}

  /** Подписывается на канал межнодовой инвалидации кэша фичефлагов. */
  onModuleInit(): void {
    if (this.destroyed || !this.redis || typeof this.redis.duplicate !== 'function') return;
    try {
      const sub = duplicateRedisClient(this.redis, 'api:feature-flag-cache-sub');
      this.subClient = sub;
      sub.on('message', (channel: string, raw: string) => {
        if (channel !== FEATURE_FLAG_CACHE_INVALIDATE_CHANNEL) return;
        this.handlePubSubMessage(raw);
      });
      sub.on('ready', () => {
        if (this.destroyed) return;
        if (this.hasConnectedOnce) {
          this.epoch += 1;
          this.cache.clear();
          this.dashboardEngine?.invalidateWidgetCache(undefined, { localOnly: true });
        }
        this.hasConnectedOnce = true;
        void this.subscribeChannel(sub);
      });
      if (sub.status === 'ready' || sub.status === undefined) {
        this.hasConnectedOnce = true;
        void this.subscribeChannel(sub);
      }
    } catch (error) {
      this.logger.warn(
        `Не удалось инициализировать Redis Pub/Sub для feature-flags: ${error instanceof Error ? error.message : String(error)}`,
      );
      this.cleanupSubClient();
    }
  }

  /** Закрывает Redis-подписку при остановке приложения. */
  onModuleDestroy(): void {
    this.destroyed = true;
    this.cleanupSubClient();
  }

  async isEnabled(key: string): Promise<boolean> {
    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.enabled;
    }
    const epochAtStart = this.epoch;
    const enabled = (await this.repository.findEnabled(key)) ?? false;
    if (this.epoch === epochAtStart) {
      this.cache.set(key, { enabled, expiresAt: Date.now() + CACHE_TTL_MS });
    }
    return enabled;
  }

  /** Включённые модули для `/auth/me` (Р14 #52): клиенту нужен список
   *  флагов, чтобы не звать закрытые модулем маршруты. Кэш общий с
   *  isEnabled не ведётся — вызов редкий (bootstrap сессии). */
  async enabledModules(): Promise<string[]> {
    return this.repository.findEnabledKeys();
  }

  /** Управление флагом: обновляет БД, сбрасывает локальный кэш, кэш виджетов и оповещает реплики. */
  async setEnabled(key: string, enabled: boolean): Promise<void> {
    await this.repository.setEnabled(key, enabled);
    this.epoch += 1;
    this.cache.delete(key);
    this.dashboardEngine?.invalidateWidgetCache(undefined, { localOnly: true });
    if (!this.redis || typeof this.redis.publish !== 'function') return;
    const payload = JSON.stringify({ senderId: this.instanceId, key });
    try {
      await runRedisCommand(this.redis, () =>
        this.redis!.publish(FEATURE_FLAG_CACHE_INVALIDATE_CHANNEL, payload),
      );
    } catch (error) {
      this.logger.warn(
        `Сбой публикации инвалидации feature-flags в Redis: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private handlePubSubMessage(raw: string): void {
    try {
      const parsed = JSON.parse(raw) as { senderId?: unknown; key?: unknown };
      if (parsed.senderId === this.instanceId) return;
      this.epoch += 1;
      if (typeof parsed.key === 'string' && parsed.key.length > 0) {
        this.cache.delete(parsed.key);
      } else {
        this.cache.clear();
      }
      this.dashboardEngine?.invalidateWidgetCache(undefined, { localOnly: true });
    } catch {
      this.epoch += 1;
      this.cache.clear();
      this.dashboardEngine?.invalidateWidgetCache(undefined, { localOnly: true });
    }
  }

  private async subscribeChannel(sub: Redis): Promise<void> {
    if (this.destroyed || this.subClient !== sub) return;
    try {
      await sub.subscribe(FEATURE_FLAG_CACHE_INVALIDATE_CHANNEL);
    } catch (error) {
      this.logger.warn(
        `Не удалось подписаться на канал feature-flags: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private cleanupSubClient(): void {
    if (!this.subClient) return;
    const sub = this.subClient;
    this.subClient = null;
    try {
      sub.removeAllListeners('message');
      sub.removeAllListeners('ready');
      sub.disconnect();
    } catch {
      // Не мешаем штатному shutdown приложения при обрыве Redis.
    }
  }
}
