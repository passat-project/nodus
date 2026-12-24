import type { PresenceEntry, PresenceStatus, UserRef } from '@nodus/contracts';

import type { MembershipStore } from './membership.ts';

/** Порог бездействия сокета, после которого статус переходит в «отошёл» (#772). */
export const PRESENCE_AWAY_AFTER_MS = 5 * 60_000;
/** Период фоновой проверки протухших сокетов (dead-man switch, #772). */
export const PRESENCE_SWEEP_INTERVAL_MS = 30_000;
/** Задержка перед переводом в `offline` после разрыва последнего сокета (#1844):
 *  сглаживает 15-минутный `auth:reauth`, F5 и краткие обрывы сети без пропадания кружочка. */
export const PRESENCE_DISCONNECT_GRACE_MS = 12_000;
/** TTL эфемерного ключа `online` в Redis (`2.5×` клиентского heartbeat 60 с, #1624). */
export const PRESENCE_ONLINE_TTL_SEC = 150;
/** Минимальный интервал перезаписи ключа `online` в Redis на одного пользователя (#1624). */
export const PRESENCE_ONLINE_WRITE_THROTTLE_MS = 30_000;
/** Префикс Redis-ключа активного присутствия (читается `WebPushQueue` в `api`, #1624). */
export const PRESENCE_ONLINE_KEY_PREFIX = 'nodus:presence:online:';
/** Окно антифлуда входящих событий `presence.activity` на одного пользователя. */
const ACTIVITY_RATE_WINDOW_MS = 10_000;
/** Максимум событий `presence.activity` на пользователя (суммарно по всем сокетам) за окно. */
const ACTIVITY_RATE_MAX = 20;

/** Окно антифлуда входящих событий `presence.activity` на уровне `userId`. */
export interface ActivityRateWindow {
  windowStart: number;
  count: number;
}

/** Проверяет и инкрементирует счётчик антифлуда `presence.activity` на уровне `userId`. */
export function allowActivityEvent(
  rates: Map<string, ActivityRateWindow>,
  userId: string,
  now: number,
): boolean {
  let rate = rates.get(userId);
  if (!rate || now - rate.windowStart >= ACTIVITY_RATE_WINDOW_MS) {
    rate = { windowStart: now, count: 0 };
    rates.set(userId, rate);
  }
  rate.count += 1;
  return rate.count <= ACTIVITY_RATE_MAX;
}

/** Вычисляет начальную активность подключающегося сокета с учётом хендшейка и grace-окна (#1844). */
export function resolveInitialSocketActive(
  handshakeAuth: unknown,
  hadGraceTimer: boolean,
  lastStatus: 'online' | 'away' | undefined,
): boolean {
  const handshakeActive = (handshakeAuth as { presenceActive?: unknown } | undefined)
    ?.presenceActive;
  if (typeof handshakeActive === 'boolean') return handshakeActive;
  return !(hadGraceTimer && lastStatus === 'away');
}

/** Best-effort зеркало активного присутствия `online` в Redis для отсрочки Web Push (#1624). */
export interface PresenceOnlineStore {
  markOnline(userId: string, ttlSec: number): void;
  clearOnline(userId: string): void;
}

/** Настройки трекера присутствия (переопределяются в тестах). */
export interface PresenceTrackerOptions {
  /** Через сколько миллисекунд без активности сокет считается `away`. */
  awayAfterMs?: number;
  /** Интервал периодической проверки `sweep` (0 отключает авто-таймер). */
  sweepIntervalMs?: number;
  /** Пауза (мс) перед переводом в `offline` при разрыве последнего сокета (0 — мгновенно, #1844). */
  disconnectGraceMs?: number;
  /** Источник текущего времени в миллисекундах (по умолчанию `Date.now`). */
  now?: () => number;
  /** Опциональное зеркало `online`-статуса в Redis (#1624). */
  onlineStore?: PresenceOnlineStore;
}

/** Собирает контрактную запись `PresenceEntry` для рассылки и снимка. */
export function buildPresenceEntry(user: UserRef, status: PresenceStatus): PresenceEntry {
  return { user, status };
}

/**
 * Пакетная сборка снимка присутствия (#1431): загружает профили одним запросом
 * (`store.userRefs`) при наличии батч-порта, снимая N+1 в PG при массовом подключении.
 */
export async function resolvePresenceSnapshot(
  store: MembershipStore,
  active: readonly { userId: string; status: PresenceStatus }[],
): Promise<PresenceEntry[]> {
  if (active.length === 0) return [];
  if (typeof store.userRefs === 'function') {
    const refs = await store.userRefs(active.map((item) => item.userId));
    const entries: PresenceEntry[] = [];
    for (const item of active) {
      const ref = refs.get(item.userId);
      if (ref) entries.push(buildPresenceEntry(ref, item.status));
    }
    return entries;
  }
  const resolved = await Promise.all(
    active.map(async (item) => ({
      status: item.status,
      ref: await store.userRef(item.userId),
    })),
  );
  return resolved.flatMap((item) => (item.ref ? [buildPresenceEntry(item.ref, item.status)] : []));
}
