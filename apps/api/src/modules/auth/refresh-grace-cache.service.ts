import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';

import { SecretBoxService } from '../../core/crypto/secret-box.service.js';
import { runRedisCommand } from '../../core/redis/redis-command.js';
import { REDIS_CLIENT } from '../../core/redis/redis.module.js';

/** Время жизни идемпотентного кэша выигравшей ротации refresh-токена (сек, совпадает с leeway 10 с, W1-06). */
const GRACE_TTL_SECONDS = 10;
/** Пауза и число повторов при гонке PG-commit ↔ Redis-SET между параллельными вкладками. */
const RETRY_DELAY_MS = 30;
const RETRY_ATTEMPTS = 3;

/**
 * Шифрованный 10-секундный grace-кэш выигравшей ротации refresh-токена (W1-06):
 * при одновременном `POST /auth/refresh` из нескольких вкладок одного браузера
 * с тем же `previousRefreshTokenHash` повторной ротации в БД не происходит —
 * проигравшие вкладки получают тот же выигравший `refreshToken` (зашифрованный
 * через `SecretBoxService` в Redis), а `accessToken` подписывается свежим.
 * Это исключает вылет мультитаба (3+ вкладки / инверсия Set-Cookie) и не
 * позволяет злоумышленнику вытеснить `previousRefreshTokenHash` повторной ротацией.
 */
@Injectable()
export class RefreshGraceCacheService {
  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly secretBox: SecretBoxService,
  ) {}

  private key(sessionId: string, previousHash: string, currentHash: string): string {
    return `nodus:auth:refresh-grace:${sessionId.toLowerCase()}:${previousHash}:${currentHash}`;
  }

  /** Сохраняет выигравший refresh-токен в зашифрованном виде на 10 секунд (best-effort). */
  async set(
    sessionId: string,
    previousHash: string,
    currentHash: string,
    refreshToken: string,
  ): Promise<void> {
    try {
      const sealed = this.secretBox.seal(refreshToken);
      await runRedisCommand(this.redis, () =>
        this.redis.set(
          this.key(sessionId, previousHash, currentHash),
          sealed,
          'EX',
          GRACE_TTL_SECONDS,
        ),
      );
    } catch {
      // Сбой Redis не должен ломать успешную ротацию выигравшей вкладки.
    }
  }

  /** Читает выигравший refresh-токен с коротким ожиданием против гонки PG-commit ↔ Redis-SET. */
  async get(sessionId: string, previousHash: string, currentHash: string): Promise<string | null> {
    const redisKey = this.key(sessionId, previousHash, currentHash);
    for (let attempt = 0; attempt < RETRY_ATTEMPTS; attempt += 1) {
      let sealed: string | null;
      try {
        sealed = await runRedisCommand(this.redis, () => this.redis.get(redisKey));
      } catch {
        return null;
      }
      if (sealed) {
        return this.secretBox.open(sealed);
      }
      if (attempt + 1 < RETRY_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
      }
    }
    return null;
  }
}
