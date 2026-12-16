import type { Server, Socket } from 'socket.io';
import {
  presenceActivityEmitSchema,
  REALTIME_EVENTS,
  type PresenceEntry,
  type PresenceStatus,
  type UserRef,
} from '@nodus/contracts';

import type { MembershipStore } from './membership.ts';
import { PRESENCE_ROOM } from './rooms.ts';

/** Порог бездействия сокета, после которого статус переходит в «отошёл» (#772). */
export const PRESENCE_AWAY_AFTER_MS = 5 * 60_000;
/** Период фоновой проверки протухших сокетов (dead-man switch, #772). */
export const PRESENCE_SWEEP_INTERVAL_MS = 30_000;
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

/** Best-effort зеркало активного присутствия `online` в Redis для отсрочки Web Push (#1624). */
export interface PresenceOnlineStore {
  markOnline(userId: string, ttlSec: number): void;
  clearOnline(userId: string): void;
}

/** Состояние активности одного подключённого сокета. */
interface SocketPresence {
  /** Момент последней активности сокета (ms) или 0 при явном `active: false`. */
  lastActiveAt: number;
}

/** Окно антифлуда входящих событий `presence.activity` на уровне `userId`. */
interface ActivityRateWindow {
  /** Начало текущего окна антифлуда (ms). */
  windowStart: number;
  /** Число событий от всех сокетов пользователя в текущем окне. */
  count: number;
}

/** Настройки трекера присутствия (переопределяются в тестах). */
export interface PresenceTrackerOptions {
  /** Через сколько миллисекунд без активности сокет считается `away`. */
  awayAfterMs?: number;
  /** Интервал периодической проверки `sweep` (0 отключает авто-таймер). */
  sweepIntervalMs?: number;
  /** Источник текущего времени в миллисекундах (по умолчанию `Date.now`). */
  now?: () => number;
  /** Опциональное зеркало `online`-статуса в Redis (#1624). */
  onlineStore?: PresenceOnlineStore;
}

/**
 * Presence (#104, #772): эфемерное состояние присутствия в памяти процесса
 * gateway (в БД не хранится).
 *
 * Правила агрегации по всем сокетам пользователя (`statusFor`):
 *  - `online` — есть хотя бы один активный сокет (`now - lastActiveAt <= awayAfterMs`);
 *  - `away` — сокеты есть, но все неактивны (`lastActiveAt === 0` или старше порога);
 *  - `offline` — живых сокетов нет.
 *
 * Broadcast `presence.updated` отправляется только при фактической смене
 * агрегированного статуса (без дубликатов).
 */
export class PresenceTracker {
  /** Карта живых сокетов по пользователю: `userId → Map<socketId, SocketPresence>`. */
  private readonly connections = new Map<string, Map<string, SocketPresence>>();
  /** Окна антифлуда `presence.activity` по `userId` (общие для всех сокетов пользователя). */
  private readonly activityRates = new Map<string, ActivityRateWindow>();
  /** Последний зафиксированный/разосланный статус (`offline` = отсутствие ключа). */
  private readonly lastStatus = new Map<string, 'online' | 'away'>();
  /** Момент последней записи `nodus:presence:online:<uid>` в Redis для троттлинга (#1624). */
  private readonly lastOnlineWriteMs = new Map<string, number>();
  private readonly store: MembershipStore;
  private readonly io: Server;
  private readonly awayAfterMs: number;
  private readonly now: () => number;
  private readonly onlineStore?: PresenceOnlineStore;
  private sweepTimer: ReturnType<typeof setInterval> | null = null;

  constructor(store: MembershipStore, io: Server, options: PresenceTrackerOptions = {}) {
    this.store = store;
    this.io = io;
    this.awayAfterMs = options.awayAfterMs ?? PRESENCE_AWAY_AFTER_MS;
    this.now = options.now ?? (() => Date.now());
    this.onlineStore = options.onlineStore;
    const sweepIntervalMs = options.sweepIntervalMs ?? PRESENCE_SWEEP_INTERVAL_MS;
    if (sweepIntervalMs > 0) {
      this.sweepTimer = setInterval(() => {
        this.sweep();
      }, sweepIntervalMs);
      // Таймер не должен удерживать event loop при штатном завершении процесса.
      this.sweepTimer.unref?.();
    }
  }

  /**
   * Синхронная регистрация сокета до async-подготовки (`join`/`userRef`):
   * гарантирует, что раннее событие `presence.activity` от клиента не потеряется.
   */
  register(socket: Socket): void {
    const userId = socket.data.userId as string;
    let sockets = this.connections.get(userId);
    if (!sockets) {
      sockets = new Map<string, SocketPresence>();
      this.connections.set(userId, sockets);
    }
    if (sockets.has(socket.id)) return;
    sockets.set(socket.id, {
      lastActiveAt: this.now(),
    });
  }

  /** Подключение аутентифицированного сокета: комната `presence`, snapshot, broadcast. */
  async connect(socket: Socket): Promise<void> {
    const userId = socket.data.userId as string;
    this.register(socket);
    // Комната = все аутентифицированные сокеты: на неё опирается и рассылка
    // корпоративных стикер-паков (#318) — сужать её только вместе с ней.
    await socket.join(PRESENCE_ROOM);
    if (!this.hasSocket(userId, socket.id)) {
      return;
    }
    const ref = await this.store.userRef(userId);
    if (!ref) {
      // Профиль недоступен — убираем сокет и пересчитываем статус, чтобы не оставлять призрака.
      this.removeSocket(userId, socket.id);
      return;
    }
    if (!this.hasSocket(userId, socket.id)) {
      return;
    }
    const now = this.now();
    const next = this.statusFor(userId, now);
    const prev = this.lastStatus.get(userId) ?? 'offline';
    if (next !== prev && next !== 'offline') {
      this.lastStatus.set(userId, next);
    }
    if (next === 'online') {
      this.touchOnlineStore(userId, now);
    }
    socket.emit(REALTIME_EVENTS.PRESENCE_SNAPSHOT, { entries: await this.snapshot(now) });
    if (!this.hasSocket(userId, socket.id)) {
      return;
    }
    if (next !== prev && (this.lastStatus.get(userId) ?? 'offline') === next) {
      this.io.to(PRESENCE_ROOM).emit(REALTIME_EVENTS.PRESENCE_UPDATED, entry(ref, next));
    }
  }

  /**
   * Обработка клиентского сигнала `presence.activity` (`{ active: boolean }`):
   * валидирует payload, применяет антифлуд, обновляет `lastActiveAt` сокета и
   * транслирует смену статуса только при фактическом переходе.
   */
  handleActivity(socket: Socket, rawPayload: unknown): boolean {
    const parsed = presenceActivityEmitSchema.safeParse(rawPayload);
    if (!parsed.success) {
      return false;
    }
    const userId = socket.data.userId as string;
    const info = this.connections.get(userId)?.get(socket.id);
    if (!info) {
      return false;
    }
    const now = this.now();
    let rate = this.activityRates.get(userId);
    if (!rate || now - rate.windowStart >= ACTIVITY_RATE_WINDOW_MS) {
      rate = { windowStart: now, count: 0 };
      this.activityRates.set(userId, rate);
    }
    rate.count += 1;
    if (rate.count > ACTIVITY_RATE_MAX) {
      return false;
    }
    info.lastActiveAt = parsed.data.active ? now : 0;
    this.syncStatus(userId, now);
    // Продлеваем TTL в Redis даже если статус уже был `online` (heartbeat раз в 60 с, троттлинг 30 с, #1624).
    if (parsed.data.active && this.statusFor(userId, now) === 'online') {
      this.touchOnlineStore(userId, now);
    }
    return true;
  }

  /** Разрыв сокета: пересчитывает агрегированный статус (возможен переход online → away или offline). */
  disconnect(socket: Socket): void {
    const userId = socket.data.userId as string;
    if (!this.removeSocket(userId, socket.id)) {
      return;
    }
    this.syncStatus(userId, this.now());
  }

  /**
   * Периодическая проверка всех подключённых пользователей: переводит в `away`
   * тех, чьи сокеты превысили порог бездействия без клиентского `active: false`.
   */
  sweep(now: number = this.now()): void {
    for (const userId of this.connections.keys()) {
      this.syncStatus(userId, now);
    }
  }

  /** Вычисляет агрегированный статус пользователя по всем его живым сокетам. */
  statusFor(userId: string, now: number = this.now()): PresenceStatus {
    const sockets = this.connections.get(userId);
    if (!sockets || sockets.size === 0) {
      return 'offline';
    }
    for (const info of sockets.values()) {
      if (info.lastActiveAt > 0 && now - info.lastActiveAt <= this.awayAfterMs) {
        return 'online';
      }
    }
    return 'away';
  }

  /** Останавливает фоновый таймер `sweep` при закрытии сервера. */
  stop(): void {
    if (this.sweepTimer !== null) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }

  private hasSocket(userId: string, socketId: string): boolean {
    return this.connections.get(userId)?.has(socketId) === true;
  }

  private removeSocket(userId: string, socketId: string): boolean {
    const sockets = this.connections.get(userId);
    if (!sockets || !sockets.delete(socketId)) {
      return false;
    }
    if (sockets.size === 0) {
      this.connections.delete(userId);
      this.activityRates.delete(userId);
    }
    return true;
  }

  private syncStatus(userId: string, now: number): void {
    const prev = this.lastStatus.get(userId) ?? 'offline';
    const next = this.statusFor(userId, now);
    if (next === prev) {
      return;
    }
    if (next === 'offline') {
      this.lastStatus.delete(userId);
    } else {
      this.lastStatus.set(userId, next);
    }
    if (next === 'online') {
      this.touchOnlineStore(userId, now);
    } else if (prev === 'online') {
      this.clearOnlineStore(userId);
    }
    void this.broadcastStatus(userId, next);
  }

  /** Обновляет ключ `online` в Redis не чаще раза в 30 с на пользователя (#1624). */
  private touchOnlineStore(userId: string, now: number): void {
    if (!this.onlineStore) return;
    const prevWrite = this.lastOnlineWriteMs.get(userId);
    if (prevWrite !== undefined && now - prevWrite < PRESENCE_ONLINE_WRITE_THROTTLE_MS) {
      return;
    }
    this.lastOnlineWriteMs.set(userId, now);
    this.onlineStore.markOnline(userId, PRESENCE_ONLINE_TTL_SEC);
  }

  /** Мгновенно удаляет ключ `online` и сбрасывает окно троттлинга (быстрый реконнект восстановит ключ, #1624). */
  private clearOnlineStore(userId: string): void {
    this.lastOnlineWriteMs.delete(userId);
    this.onlineStore?.clearOnline(userId);
  }

  private async broadcastStatus(userId: string, status: PresenceStatus): Promise<void> {
    try {
      const ref = await this.store.userRef(userId);
      if (!ref) return;
      // Перепроверяем актуальность статуса после async-запроса профиля.
      if ((this.lastStatus.get(userId) ?? 'offline') !== status) return;
      this.io.to(PRESENCE_ROOM).emit(REALTIME_EVENTS.PRESENCE_UPDATED, entry(ref, status));
    } catch {
      // Временный сбой чтения профиля не роняет процесс шлюза.
    }
  }

  private async snapshot(now: number): Promise<PresenceEntry[]> {
    const active: Array<{ userId: string; status: PresenceStatus }> = [];
    for (const userId of this.connections.keys()) {
      const status = this.statusFor(userId, now);
      if (status !== 'offline') {
        active.push({ userId, status });
      }
    }
    if (active.length === 0) return [];
    // Пакетная загрузка профилей (#1431): снимает N+1 в PG при массовом подключении.
    if (typeof this.store.userRefs === 'function') {
      const refs = await this.store.userRefs(active.map((item) => item.userId));
      const entries: PresenceEntry[] = [];
      for (const item of active) {
        const ref = refs.get(item.userId);
        if (ref) entries.push(entry(ref, item.status));
      }
      return entries;
    }
    const resolved = await Promise.all(
      active.map(async (item) => ({
        status: item.status,
        ref: await this.store.userRef(item.userId),
      })),
    );
    return resolved.flatMap((item) => (item.ref ? [entry(item.ref, item.status)] : []));
  }
}

/** Собирает контрактную запись `PresenceEntry` для рассылки и снимка. */
function entry(user: UserRef, status: PresenceStatus): PresenceEntry {
  return { user, status };
}
