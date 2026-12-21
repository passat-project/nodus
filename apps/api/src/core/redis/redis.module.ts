import { Global, Inject, Module, type OnModuleDestroy } from '@nestjs/common';
import type { Redis } from 'ioredis';

import { createRedisClient } from './redis-connection.js';

/** Токен подключения Redis (конвенция ключей — `nodus:<module>:*`). */
export const REDIS_CLIENT = 'REDIS_CLIENT';
const REDIS_QUIT_TIMEOUT_MS = 2_000;

/**
 * Общий клиент Redis: идемпотентность (ADR-0005), кэши; позже — BullMQ.
 * maxRetriesPerRequest=null + lazyConnect=false — стандарт для ioredis v5.
 */
@Global()
@Module({
  providers: [
    {
      provide: REDIS_CLIENT,
      useFactory: (): Redis => {
        const url = process.env.REDIS_URL;
        if (!url) {
          throw new Error('REDIS_URL не задан');
        }
        return createRedisClient(url, 'api:shared', {
          maxRetriesPerRequest: null,
          enableReadyCheck: true,
        });
      },
    },
  ],
  exports: [REDIS_CLIENT],
})
export class RedisModule implements OnModuleDestroy {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  /** Мягко завершает соединение Redis (`quit`) с таймаутом и fallback на `disconnect` (W1-18). */
  async onModuleDestroy(): Promise<void> {
    if (this.redis.status !== 'ready') {
      this.redis.disconnect();
      return;
    }
    let timer: NodeJS.Timeout | null = null;
    try {
      await Promise.race([
        this.redis.quit(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('Redis quit timeout')), REDIS_QUIT_TIMEOUT_MS);
          timer.unref();
        }),
      ]);
    } catch {
      this.redis.disconnect();
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
