import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';

/** Атомарное снятие Redis-лока только при совпадении уникального токена владельца. */
const RELEASE_LOCK_LUA = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('del', KEYS[1])
else
  return 0
end
`;

/** Захватывает распределённый Redis-лок с уникальным токеном; возвращает токен или `null`, если занят. */
export async function acquireRedisLock(
  redis: Redis,
  key: string,
  ttlMs: number,
): Promise<string | null> {
  const token = randomUUID();
  const ok = await redis.set(key, token, 'PX', ttlMs, 'NX');
  return ok === 'OK' ? token : null;
}

/** Безопасно освобождает Redis-лок по токену (не удаляет чужой лок после истечения TTL). */
export async function releaseRedisLock(redis: Redis, key: string, token: string): Promise<void> {
  await redis.eval(RELEASE_LOCK_LUA, 1, key, token).catch(() => undefined);
}
