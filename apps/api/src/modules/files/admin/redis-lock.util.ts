import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';

import { runRedisCommand } from '../../../core/redis/redis-command.js';

/** Атомарное снятие Redis-лока только при совпадении уникального токена владельца. */
const RELEASE_LOCK_LUA = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('del', KEYS[1])
else
  return 0
end
`;

/** Атомарное продление TTL Redis-лока только при совпадении токена владельца (#1709). */
const EXTEND_LOCK_LUA = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('pexpire', KEYS[1], ARGV[2])
else
  return 0
end
`;

/** Локальные in-memory локи для режимов без Redis (тесты/одиночный процесс). */
const memoryLocks = new Map<string, { token: string; expiresAt: number }>();

/** Захватывает распределённый Redis-лок (или локальный fallback-лок); возвращает токен или `null`. */
export async function acquireRedisLock(
  redis: Redis | undefined,
  key: string,
  ttlMs: number,
): Promise<string | null> {
  const token = randomUUID();
  if (!redis) {
    const now = Date.now();
    const existing = memoryLocks.get(key);
    if (existing && existing.expiresAt > now) return null;
    memoryLocks.set(key, { token, expiresAt: now + ttlMs });
    return token;
  }
  const ok = await runRedisCommand(redis, () => redis.set(key, token, 'PX', ttlMs, 'NX'));
  return ok === 'OK' ? token : null;
}

/** Продлевает TTL активного лока (для длительных задач переиндексации и сверки SILO, #1709). */
export async function extendRedisLock(
  redis: Redis | undefined,
  key: string,
  token: string,
  ttlMs: number,
): Promise<boolean> {
  if (!redis) {
    const existing = memoryLocks.get(key);
    if (!existing || existing.token !== token) return false;
    existing.expiresAt = Date.now() + ttlMs;
    return true;
  }
  const res = await runRedisCommand(redis, () =>
    redis.eval(EXTEND_LOCK_LUA, 1, key, token, String(ttlMs)),
  ).catch(() => 0);
  return Number(res) === 1;
}

/**
 * Запускает фоновый heartbeat-таймер продления TTL лока каждые `ttlMs / 3` (с `.unref()`).
 * Возвращает функцию остановки, которую обязательно вызывать в `finally`.
 */
export function startRedisLockHeartbeat(
  redis: Redis | undefined,
  key: string,
  token: string,
  ttlMs: number,
): () => void {
  const intervalMs = Math.max(1_000, Math.floor(ttlMs / 3));
  const timer = setInterval(() => {
    void extendRedisLock(redis, key, token, ttlMs);
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

/** Безопасно освобождает Redis-лок (или локальный fallback-лок) по токену. */
export async function releaseRedisLock(
  redis: Redis | undefined,
  key: string,
  token: string,
): Promise<void> {
  if (!redis) {
    const existing = memoryLocks.get(key);
    if (existing && existing.token === token) memoryLocks.delete(key);
    return;
  }
  await runRedisCommand(redis, () => redis.eval(RELEASE_LOCK_LUA, 1, key, token)).catch(
    () => undefined,
  );
}
