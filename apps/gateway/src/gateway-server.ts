import { createServer, type Server as HttpServer } from 'node:http';
import { Server, type Socket } from 'socket.io';
import type { Redis } from 'ioredis';
import { REALTIME_EVENTS } from '@nodus/contracts';

import { createAccessTokenVerifier, type AccessTokenVerifier } from './auth.ts';
import { ChatEventsConsumer } from './fanout.ts';
import { buildHealthPayload } from './health-payload.ts';
import type { MembershipStore, UserStatusReader } from './membership.ts';
import { PresenceTracker, type PresenceOnlineStore } from './presence.ts';
import { LocalRevocationCache, type TokenRevokedChecker } from './revoked.ts';
import { registerRoomHandlers, sessionRoom, userRoom } from './rooms.ts';
import { AUTH_REVOKED_EVENT } from './route-revocation-events.ts';
import { TypingThrottler } from './typing.ts';

/** Период проверки истечения `exp` на открытых WS-сокетах (30 с, W1-04). */
const EXP_SWEEP_INTERVAL_MS = 30_000;

export interface GatewayDeps {
  jwtSecret: string;
  store: MembershipStore & UserStatusReader;
  redis: Redis;
  /** Имя consumer group стрима (тесты подставляют изолированное). */
  consumerGroup?: string;
  /** Проверка стоп-листа access-токенов на хендшейке (#101); обязательна:
   *  отдельный НЕблокирующий Redis-клиент из main.ts. `null` — выключить
   *  (health-тесты и изолированные сборки). */
  isTokenRevoked: TokenRevokedChecker | null;
  /** Опциональное зеркало `online`-статуса в Redis для отсрочки Web Push (#1624). */
  presenceOnlineStore?: PresenceOnlineStore;
  /** Переопределение grace-окна ухода в `offline` (только для быстрых интеграционных тестов, #1844). */
  presenceDisconnectGraceMs?: number;
}

export interface GatewayServer {
  httpServer: HttpServer;
  io: Server;
  consumer: ChatEventsConsumer;
  /** Запуск консьюмера стрима (после listen). Идемпотентен. */
  startFanout(): Promise<void>;
  close(): Promise<void>;
}

/**
 * Сборка WS-gateway (используется main.ts и интеграционными тестами):
 * HTTP только для /health; всё остальное — Socket.IO (auth-хендшейк →
 * user-комната + presence → обработчики комнат/typing → fanout стрима).
 */
export function createGatewayServer(deps: GatewayDeps): GatewayServer {
  // Заполняется ниже (консьюмеру нужен io): /health отвечает только после
  // того, как сервер начал слушать, — к этому моменту ссылка установлена.
  let consumer: ChatEventsConsumer | null = null;
  const httpServer = createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
      // Здоровье = способность доставлять события (AUD-021): нет соединения
      // с Redis или чтение потока не удаётся дольше порога → 503.
      const healthy = consumer ? consumer.isHealthy() : true;
      res.writeHead(healthy ? 200 : 503, { 'content-type': 'application/json' });
      res.end(JSON.stringify(buildHealthPayload(healthy)));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not_found' }));
  });

  const io = new Server(httpServer);
  const verify: AccessTokenVerifier = createAccessTokenVerifier(deps.jwtSecret);
  const isTokenRevoked = deps.isTokenRevoked;
  const localRevocations = new LocalRevocationCache();
  const typing = new TypingThrottler(io, deps.store);
  const presence = new PresenceTracker(deps.store, io, {
    onlineStore: deps.presenceOnlineStore,
    disconnectGraceMs: deps.presenceDisconnectGraceMs,
  });

  // Периодическая проверка `exp` на открытых сокетах (W1-04): протухший JWT
  // получает `auth:reauth` и разрыв (живой клиент бесшовно обновит токен через refresh).
  const expSweepTimer = setInterval(() => {
    const now = Date.now();
    for (const socket of io.sockets.sockets.values()) {
      const expiresAtMs = (socket.data as { expiresAtMs?: number | null }).expiresAtMs;
      if (typeof expiresAtMs === 'number' && now >= expiresAtMs) {
        socket.emit('auth:reauth', { reason: 'token_expired' });
        socket.disconnect(true);
      }
    }
  }, EXP_SWEEP_INTERVAL_MS);
  expSweepTimer.unref();

  io.use((socket, next) => {
    void (async () => {
      const identity = await verify(socket.handshake.auth?.token);
      if (!identity) return next(new Error('unauthorized'));
      if (
        localRevocations.isRevoked(identity.userId, identity.issuedAtSeconds, identity.sid) ||
        (isTokenRevoked &&
          (await isTokenRevoked(identity.userId, identity.issuedAtSeconds, identity.sid)))
      ) {
        return next(new Error('unauthorized'));
      }
      let active: boolean;
      try {
        active = await deps.store.isActiveUser(identity.userId);
      } catch (error: unknown) {
        console.error('[gateway] user status check failed:', error);
        return next(new Error('unavailable'));
      }
      if (!active) return next(new Error('unauthorized'));
      // Повторная проверка локального стоп-листа после await БД (закрывает TOCTOU-гонку хендшейка).
      if (localRevocations.isRevoked(identity.userId, identity.issuedAtSeconds, identity.sid)) {
        return next(new Error('unauthorized'));
      }
      socket.data.userId = identity.userId;
      socket.data.sid = identity.sid;
      socket.data.issuedAtSeconds = identity.issuedAtSeconds;
      socket.data.expiresAtMs =
        identity.expiresAtSeconds !== undefined ? identity.expiresAtSeconds * 1000 : null;
      next();
    })().catch((error: unknown) => {
      console.error('[gateway] handshake check failed:', error);
      next(new Error('unauthorized'));
    });
  });

  io.on('connection', (socket: Socket) => {
    registerRoomHandlers(socket, deps.store);
    presence.register(socket);
    socket.on(REALTIME_EVENTS.PRESENCE_ACTIVITY, (payload: unknown) => {
      presence.handleActivity(socket, payload);
    });
    socket.on(REALTIME_EVENTS.TYPING, (payload: unknown) => {
      void typing.handle(socket, payload);
    });
    socket.on('disconnect', () => {
      const userId = socket.data.userId as string;
      const sid =
        typeof socket.data.sid === 'string' && socket.data.sid.length > 0 ? socket.data.sid : null;
      const issuedAtSeconds = socket.data.issuedAtSeconds as number | undefined;
      // Принудительный отзыв сессии/деактивация — уводим в offline сразу; штатный разрыв и
      // 15-минутный `auth:reauth` проходят через grace-окно без мигания статуса (#1844).
      const immediate = localRevocations.isRevoked(userId, issuedAtSeconds, sid);
      presence.disconnect(socket, { immediate });
      typing.forget(userId);
    });
    void (async () => {
      const userId = socket.data.userId as string;
      const sid =
        typeof socket.data.sid === 'string' && socket.data.sid.length > 0 ? socket.data.sid : null;
      const issuedAtSeconds = socket.data.issuedAtSeconds as number | undefined;
      await socket.join(userRoom(userId));
      if (sid) {
        await socket.join(sessionRoom(sid));
      }
      // TOCTOU-проверка после входа в комнаты: если отзыв пришёл, пока сокет ещё не был в комнате, рвём сразу.
      if (localRevocations.isRevoked(userId, issuedAtSeconds, sid)) {
        socket.emit(AUTH_REVOKED_EVENT, { reason: 'access_revoked' });
        socket.disconnect(true);
        return;
      }
      await presence.connect(socket);
    })().catch((error: unknown) => {
      console.error('[gateway] connection setup failed:', error);
      socket.conn.close();
    });
  });

  const consumerInstance = new ChatEventsConsumer(deps.redis, io, deps.store, {
    group: deps.consumerGroup,
    localRevocations,
    onUserRevoked: (userId) => presence.forceOffline(userId),
  });
  consumer = consumerInstance;

  return {
    httpServer,
    io,
    consumer: consumerInstance,
    startFanout() {
      return consumerInstance.start();
    },
    async close() {
      clearInterval(expSweepTimer);
      presence.stop();
      await consumer.stop();
      await io.close();
      // Повторный идемпотентный stop() после закрытия сокетов гарантирует отсутствие висячих таймеров (#1844).
      presence.stop();
      await new Promise<void>((resolve) => {
        httpServer.close(() => {
          resolve();
        });
      });
    },
  };
}
