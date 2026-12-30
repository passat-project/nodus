import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { DIRECTORY_EVENTS, type DomainEventHandler } from '@nodus/contracts';

import { runRedisCommand } from '../redis/redis-command.js';

/** Размер батча, период опроса и потолок drain-батчей за один проход outbox (#1278). */
export const DISPATCHER_BATCH_SIZE = 100;
export const DISPATCHER_POLL_INTERVAL_MS = 250;
export const DISPATCHER_MAX_DRAIN_BATCHES = 20;
/** Потолок записей в `retries` и `notIn` (защита от утечки RAM и лимита 32K параметров PG, W1-17). */
export const DISPATCHER_MAX_RETRIES_TRACKED = 5_000;
export const DISPATCHER_MAX_EXCLUDED_PER_QUERY = 2_000;
/** Таймаут ожидания in-flight прохода при остановке приложения (мс, W1-17). */
export const DISPATCHER_SHUTDOWN_WAIT_MS = 5_000;

/** Параметры межпроцессного Redis-замка диспетчера (защита от двойного исполнения на rolling deploy, W1-17). */
const DISPATCHER_LOCK_KEY = 'nodus:core:outbox:dispatcher-lock';
const DISPATCHER_LOCK_TTL_MS = 30_000;
const DISPATCHER_LOCK_HEARTBEAT_MS = 10_000;
const EXTEND_LOCK_LUA = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) end return 0`;
const RELEASE_LOCK_LUA = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0`;

/**
 * Параметры бэкоффа упорно падающего события: первые попытки без паузы
 * (транзиентный сбой), затем экспонента до потолка; после `POISON_ATTEMPTS`
 * упавший обработчик снимается с повторов (AUD-012, #267).
 */
export const DISPATCHER_FREE_RETRIES = 2;
export const DISPATCHER_BACKOFF_BASE_MS = 2_000;
export const DISPATCHER_BACKOFF_MAX_MS = 5 * 60_000;
export const DISPATCHER_POISON_ATTEMPTS = 8;

/**
 * События отзыва доступа, для которых `RedisStreamPublisher` дожидается доставки
 * критичных security-обработчиков (`static readonly critical = true`) перед
 * отправкой в gateway, чтобы исключить гонку 50 мс vs 250 мс (W1-07).
 */
export const CRITICAL_DELIVERY_BEFORE_FANOUT_EVENTS: ReadonlySet<string> = new Set([
  DIRECTORY_EVENTS.USER_DEACTIVATED,
  DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED,
  DIRECTORY_EVENTS.USER_PASSWORD_RESET_ISSUED,
  DIRECTORY_EVENTS.USER_PASSWORD_CHANGED,
  DIRECTORY_EVENTS.USER_EMAIL_CHANGED,
  DIRECTORY_EVENTS.USER_SESSION_REVOKED,
  DIRECTORY_EVENTS.USER_SESSIONS_REVOKED,
]);

/** Тип NestJS-обработчика доменного события с декларативной подпиской `eventType`/`eventTypes`. */
export type DispatcherHandlerInstance = DomainEventHandler & {
  constructor: {
    eventType?: string;
    eventTypes?: readonly string[];
    /** Критичный security-обработчик: не снимается с повторов (poison-pill) и блокирует ранний fanout (W1-07, W1-17). */
    critical?: boolean;
    name: string;
  };
};

/** Состояние экспоненциального бэкоффа для падающего события. */
export interface DispatcherRetryState {
  attempts: number;
  retryAt: number;
  /** Счётчик попыток на каждый обработчик события (DATA-10: сбой соседа не хоронит новый обработчик). */
  handlerAttempts: Map<string, number>;
}

/** Признак критичного security-обработчика, который нельзя снимать с повторов (W1-17). */
export function isCriticalHandler(handler: DispatcherHandlerInstance): boolean {
  return handler.constructor?.critical === true;
}

/** Вычисляет задержку следующего повтора события с экспоненциальным бэкоффом. */
export function computeDispatcherRetryDelayMs(attempts: number): number {
  return attempts <= DISPATCHER_FREE_RETRIES
    ? 0
    : Math.min(
        DISPATCHER_BACKOFF_BASE_MS * 2 ** (attempts - DISPATCHER_FREE_RETRIES - 1),
        DISPATCHER_BACKOFF_MAX_MS,
      );
}

/** Проверяет флаг `retryForever: true` на ошибке обработчика (например, недоступность Redis, #1108). */
export function isRetryForeverError(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === 'object' &&
    (error as { retryForever?: unknown }).retryForever === true
  );
}

/** Проверяет код Prisma `P2003` (FK-ошибка при конкурентном удалении строки события). */
export function isPrismaFkError(error: unknown): boolean {
  return (
    error !== null && typeof error === 'object' && (error as { code?: unknown }).code === 'P2003'
  );
}

/**
 * Берёт межпроцессный Redis-замок на один проход диспетчера (с heartbeat-продлением).
 * Возвращает функцию освобождения, `null` — замок занят другой репликой (пропуск тика),
 * при недоступности Redis — fail-open (возвращает no-op, чтобы outbox не встал).
 */
export async function acquireDispatcherLock(
  redis: Redis | undefined,
): Promise<(() => Promise<void>) | null> {
  if (!redis) return async () => undefined;
  const token = randomUUID();
  let acquired: string | null;
  try {
    acquired = await runRedisCommand(redis, () =>
      redis.set(DISPATCHER_LOCK_KEY, token, 'PX', DISPATCHER_LOCK_TTL_MS, 'NX'),
    );
  } catch {
    return async () => undefined; // fail-open при недоступности Redis
  }
  if (acquired !== 'OK') return null;
  const heartbeat = setInterval(() => {
    void runRedisCommand(redis, () =>
      redis.eval(EXTEND_LOCK_LUA, 1, DISPATCHER_LOCK_KEY, token, DISPATCHER_LOCK_TTL_MS),
    ).catch(() => undefined);
  }, DISPATCHER_LOCK_HEARTBEAT_MS);
  heartbeat.unref();
  return async () => {
    clearInterval(heartbeat);
    await runRedisCommand(redis, () =>
      redis.eval(RELEASE_LOCK_LUA, 1, DISPATCHER_LOCK_KEY, token),
    ).catch(() => undefined);
  };
}

/** Ждёт промис не дольше `timeoutMs` (с unref-таймером, чтобы не держать event loop). */
export async function awaitWithTimeout(
  promise: Promise<unknown>,
  timeoutMs: number,
): Promise<void> {
  let timer: NodeJS.Timeout | null = null;
  try {
    await Promise.race([
      promise.catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
        timer.unref();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Собирает карты подписчиков и критичных обработчиков из провайдеров `DiscoveryService` (#952, W1-07). */
export function collectDispatcherHandlers(providers: ReadonlyArray<{ instance?: unknown }>): {
  handlers: Map<string, DispatcherHandlerInstance[]>;
  criticalByType: Map<string, string[]>;
} {
  const handlers = new Map<string, DispatcherHandlerInstance[]>();
  const criticalByType = new Map<string, string[]>();
  for (const wrapper of providers) {
    const instance = wrapper.instance as DispatcherHandlerInstance | undefined;
    if (!instance || typeof instance.handle !== 'function') continue;
    const types = new Set<string>();
    if (typeof instance.constructor?.eventType === 'string') {
      types.add(instance.constructor.eventType);
    }
    const extra = instance.constructor?.eventTypes;
    for (const type of Array.isArray(extra) ? extra : []) {
      if (typeof type === 'string') types.add(type);
    }
    const critical = isCriticalHandler(instance);
    for (const eventType of types) {
      const list = handlers.get(eventType) ?? [];
      list.push(instance);
      handlers.set(eventType, list);
      if (critical) {
        const crit = criticalByType.get(eventType) ?? [];
        if (!crit.includes(instance.constructor.name)) crit.push(instance.constructor.name);
        criticalByType.set(eventType, crit);
      }
    }
  }
  return { handlers, criticalByType };
}

/** Собирает id событий, чей бэкофф ещё не истёк (ограничено `DISPATCHER_MAX_EXCLUDED_PER_QUERY`). */
export function collectDeferredRetryIds(
  retries: ReadonlyMap<string, DispatcherRetryState>,
  now: number,
): string[] {
  const ids: string[] = [];
  for (const [id, state] of retries) {
    if (state.retryAt > now) {
      ids.push(id);
      if (ids.length >= DISPATCHER_MAX_EXCLUDED_PER_QUERY) break;
    }
  }
  return ids;
}

/** Проверяет, что все указанные `eventIds` уже находятся на активном бэкоффе. */
export function areAllEventsDeferred(
  retries: ReadonlyMap<string, DispatcherRetryState>,
  eventIds: readonly string[] | undefined,
  now: number,
): boolean {
  if (!eventIds || eventIds.length === 0) return false;
  return eventIds.every((id) => {
    const state = retries.get(id);
    return state !== undefined && state.retryAt > now;
  });
}
