import type { Server, Socket } from 'socket.io';
import {
  presenceActivityEmitSchema,
  REALTIME_EVENTS,
  type PresenceEntry,
  type PresenceStatus,
} from '@nodus/contracts';

import type { MembershipStore } from './membership.ts';
import {
  allowActivityEvent,
  buildPresenceEntry,
  PRESENCE_AWAY_AFTER_MS,
  PRESENCE_DISCONNECT_GRACE_MS,
  PRESENCE_ONLINE_TTL_SEC,
  PRESENCE_ONLINE_WRITE_THROTTLE_MS,
  PRESENCE_SWEEP_INTERVAL_MS,
  resolveInitialSocketActive,
  resolvePresenceSnapshot,
  type ActivityRateWindow,
  type PresenceOnlineStore,
  type PresenceTrackerOptions,
} from './presence-snapshot.ts';
import { PRESENCE_ROOM } from './rooms.ts';

export {
  PRESENCE_AWAY_AFTER_MS,
  PRESENCE_DISCONNECT_GRACE_MS,
  PRESENCE_ONLINE_KEY_PREFIX,
  PRESENCE_ONLINE_TTL_SEC,
  PRESENCE_ONLINE_WRITE_THROTTLE_MS,
  PRESENCE_SWEEP_INTERVAL_MS,
  type PresenceOnlineStore,
  type PresenceTrackerOptions,
} from './presence-snapshot.ts';

/** Состояние активности одного подключённого сокета. */
interface SocketPresence {
  /** Момент последней активности сокета (ms) или 0 при явном `active: false`. */
  lastActiveAt: number;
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
  /** Отложенные таймеры ухода в `offline` на время grace-окна переподключения (#1844). */
  private readonly disconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly store: MembershipStore;
  private readonly io: Server;
  private readonly awayAfterMs: number;
  private readonly disconnectGraceMs: number;
  private readonly now: () => number;
  private readonly onlineStore?: PresenceOnlineStore;
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  /** Трекер остановлен (`stop()`): новые grace-таймеры и рассылки запрещены (#1844). */
  private stopped = false;

  constructor(store: MembershipStore, io: Server, options: PresenceTrackerOptions = {}) {
    this.store = store;
    this.io = io;
    this.awayAfterMs = options.awayAfterMs ?? PRESENCE_AWAY_AFTER_MS;
    this.disconnectGraceMs = options.disconnectGraceMs ?? PRESENCE_DISCONNECT_GRACE_MS;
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
   * Отменяет grace-таймер ухода в `offline` и учитывает начальный `presenceActive`
   * из хендшейка, чтобы переподключение `away`-клиента не мигало зелёным (#1844).
   */
  register(socket: Socket): void {
    const userId = socket.data.userId as string;
    const hadGraceTimer = this.clearDisconnectGrace(userId);
    let sockets = this.connections.get(userId);
    if (!sockets) {
      sockets = new Map<string, SocketPresence>();
      this.connections.set(userId, sockets);
    }
    if (sockets.has(socket.id)) return;
    const initialActive = resolveInitialSocketActive(
      socket.handshake?.auth,
      hadGraceTimer,
      this.lastStatus.get(userId),
    );
    sockets.set(socket.id, { lastActiveAt: initialActive ? this.now() : 0 });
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
      // Профиль недоступен — убираем сокет и пересчитываем статус, чтобы очистить кэш и Redis (#1844).
      this.removeSocket(userId, socket.id);
      this.syncStatus(userId, this.now());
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
    } else if (prev === 'online') {
      // Переподключение в grace-окне с `presenceActive: false` (`online → away`)
      // обязано немедленно удалить Redis-ключ, чтобы Web Push не откладывались (#1844).
      this.clearOnlineStore(userId);
    }
    socket.emit(REALTIME_EVENTS.PRESENCE_SNAPSHOT, { entries: await this.snapshot(now) });
    if (!this.hasSocket(userId, socket.id)) {
      return;
    }
    if (next !== prev && (this.lastStatus.get(userId) ?? 'offline') === next) {
      this.io
        .to(PRESENCE_ROOM)
        .emit(REALTIME_EVENTS.PRESENCE_UPDATED, buildPresenceEntry(ref, next));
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
    if (!allowActivityEvent(this.activityRates, userId, now)) {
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

  /**
   * Разрыв сокета: пересчитывает статус; для последнего сокета при штатном разрыве
   * удерживает текущий статус на `disconnectGraceMs`, чтобы 15-минутный `auth:reauth`
   * и F5 не вызывали пропадания индикатора активности (#1844). При `immediate: true`
   * (отзыв сессии/деактивация) переводит в `offline` сразу.
   */
  disconnect(socket: Socket, options?: { immediate?: boolean }): void {
    const userId = socket.data.userId as string;
    if (!this.removeSocket(userId, socket.id)) {
      return;
    }
    if (this.stopped) {
      this.clearDisconnectGrace(userId);
      return;
    }
    const hasRemaining = this.connections.has(userId);
    if (
      hasRemaining ||
      options?.immediate ||
      this.disconnectGraceMs <= 0 ||
      !this.lastStatus.has(userId)
    ) {
      this.clearDisconnectGrace(userId);
      this.syncStatus(userId, this.now());
      return;
    }
    this.scheduleDisconnectGrace(userId);
  }

  /**
   * Принудительно уводит пользователя в `offline` (деактивация, сброс пароля,
   * `logout-all`): сбрасывает активное grace-окно и очищает Redis-ключ даже если
   * живых сокетов на узле уже не осталось (#1844).
   */
  forceOffline(userId: string): void {
    this.clearDisconnectGrace(userId);
    this.connections.delete(userId);
    this.activityRates.delete(userId);
    if (this.stopped) {
      this.lastStatus.delete(userId);
      this.clearOnlineStore(userId);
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

  /** Вычисляет агрегированный статус пользователя по всем его живым сокетам и grace-окну. */
  statusFor(userId: string, now: number = this.now()): PresenceStatus {
    const sockets = this.connections.get(userId);
    if (!sockets || sockets.size === 0) {
      return this.disconnectTimers.has(userId)
        ? (this.lastStatus.get(userId) ?? 'offline')
        : 'offline';
    }
    for (const info of sockets.values()) {
      if (info.lastActiveAt > 0 && now - info.lastActiveAt <= this.awayAfterMs) {
        return 'online';
      }
    }
    return 'away';
  }

  /** Останавливает фоновый таймер `sweep` и все grace-таймеры при закрытии сервера. */
  stop(): void {
    this.stopped = true;
    if (this.sweepTimer !== null) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    for (const timer of this.disconnectTimers.values()) {
      clearTimeout(timer);
    }
    this.disconnectTimers.clear();
  }

  private scheduleDisconnectGrace(userId: string): void {
    if (this.stopped) return;
    this.clearDisconnectGrace(userId);
    const timer = setTimeout(() => {
      this.disconnectTimers.delete(userId);
      if (!this.stopped && !this.connections.has(userId)) {
        this.syncStatus(userId, this.now());
      }
    }, this.disconnectGraceMs);
    timer.unref?.();
    this.disconnectTimers.set(userId, timer);
  }

  private clearDisconnectGrace(userId: string): boolean {
    const timer = this.disconnectTimers.get(userId);
    if (timer === undefined) return false;
    clearTimeout(timer);
    this.disconnectTimers.delete(userId);
    return true;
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
      this.io
        .to(PRESENCE_ROOM)
        .emit(REALTIME_EVENTS.PRESENCE_UPDATED, buildPresenceEntry(ref, status));
    } catch {
      // Временный сбой чтения профиля не роняет процесс шлюза.
    }
  }

  private async snapshot(now: number): Promise<PresenceEntry[]> {
    const active: Array<{ userId: string; status: PresenceStatus }> = [];
    const seen = new Set<string>();
    for (const userId of this.connections.keys()) {
      seen.add(userId);
      const status = this.statusFor(userId, now);
      if (status !== 'offline') {
        active.push({ userId, status });
      }
    }
    // Включаем пользователей в grace-окне переподключения, чтобы новые клиенты не видели «дырку» (#1844).
    for (const userId of this.disconnectTimers.keys()) {
      if (seen.has(userId)) continue;
      const status = this.lastStatus.get(userId);
      if (status) {
        active.push({ userId, status });
      }
    }
    return resolvePresenceSnapshot(this.store, active);
  }
}
