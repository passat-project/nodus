import { SignJWT } from 'jose';
import { io as clientIo, type Socket as ClientSocket } from 'socket.io-client';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DOMAIN_EVENTS_STREAM, REALTIME_EVENTS } from '@nodus/contracts';

import { createGatewayServer, type GatewayServer } from '../../src/gateway-server.js';
import { PgMembershipStore } from '../../src/membership.js';
import { ensureGatewayTestDatabase, type GatewayTestDb } from './test-db.js';

/**
 * Интеграционный тест presence.activity → presence.updated / presence.snapshot (#772):
 * проверяет живой обмен по Socket.IO между несколькими клиентами.
 */
describe.skipIf(!process.env.DATABASE_URL || !process.env.REDIS_URL || !process.env.JWT_SECRET)(
  'gateway: presence.activity (integration, #772)',
  () => {
    let testDb: GatewayTestDb;
    let gateway: GatewayServer;
    let redis: Redis;
    let store: PgMembershipStore;
    let baseUrl: string;
    const consumerGroup = `nodus:gateway-pres-${crypto.randomUUID().slice(0, 8)}`;
    const sockets: ClientSocket[] = [];

    beforeAll(async () => {
      testDb = await ensureGatewayTestDatabase(process.env.DATABASE_URL!);
      redis = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: null });
      store = new PgMembershipStore(testDb.url);
      gateway = createGatewayServer({
        jwtSecret: process.env.JWT_SECRET!,
        store,
        redis,
        consumerGroup,
        isTokenRevoked: null,
      });
      await new Promise<void>((resolve) => {
        gateway.httpServer.listen(0, '127.0.0.1', () => resolve());
      });
      const port = (gateway.httpServer.address() as { port: number }).port;
      baseUrl = `http://127.0.0.1:${port}`;
    }, 60_000);

    afterAll(async () => {
      for (const socket of sockets) {
        socket.disconnect();
      }
      await gateway?.close();
      await redis?.xgroup('DESTROY', DOMAIN_EVENTS_STREAM, consumerGroup).catch(() => undefined);
      redis?.disconnect();
      await store?.close();
      await testDb?.cleanup();
    }, 60_000);

    function token(userId: string): Promise<string> {
      return new SignJWT({ sid: 'it-presence' })
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject(userId)
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(new TextEncoder().encode(process.env.JWT_SECRET!));
    }

    async function connectWithSnapshot(userId: string): Promise<{
      socket: ClientSocket;
      snapshot: { entries: { user: { id: string }; status: string }[] };
    }> {
      const socket = clientIo(baseUrl, {
        auth: { token: await token(userId) },
        transports: ['websocket'],
        reconnection: false,
        forceNew: true,
      });
      sockets.push(socket);
      const snapshot = new Promise<{ entries: { user: { id: string }; status: string }[] }>(
        (resolve) => {
          socket.once(REALTIME_EVENTS.PRESENCE_SNAPSHOT, resolve);
        },
      );
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('connect_error', reject);
      });
      return { socket, snapshot: await snapshot };
    }

    /** Ожидает событие `presence.updated` строго для указанного `userId` (исключает гонку со своим `online`). */
    function waitForUserPresence(
      socket: ClientSocket,
      userId: string,
    ): Promise<{ user: { id: string }; status: string }> {
      return new Promise((resolve) => {
        const handler = (raw: unknown) => {
          const payload = raw as { user?: { id?: string }; status?: string };
          if (payload.user?.id === userId && typeof payload.status === 'string') {
            socket.off(REALTIME_EVENTS.PRESENCE_UPDATED, handler);
            resolve({ user: { id: payload.user.id }, status: payload.status });
          }
        };
        socket.on(REALTIME_EVENTS.PRESENCE_UPDATED, handler);
      });
    }

    it('presence.activity: переключение online ↔ away и снимок со статусом away', async () => {
      const aliceId = testDb.users[0]!.id;
      const bobId = testDb.users[1]!.id;
      const alice = await connectWithSnapshot(aliceId);
      const bob = await connectWithSnapshot(bobId);

      const bobSeesAway = waitForUserPresence(bob.socket, aliceId);
      alice.socket.emit(REALTIME_EVENTS.PRESENCE_ACTIVITY, { active: false });
      const awayUpdate = await bobSeesAway;
      expect(awayUpdate.user.id).toBe(aliceId);
      expect(awayUpdate.status).toBe('away');

      // Новое подключение получает в snapshot актуальный статус away для alice.
      const observer = await connectWithSnapshot(bobId);
      const aliceEntry = observer.snapshot.entries.find((entry) => entry.user.id === aliceId);
      expect(aliceEntry?.status).toBe('away');

      const bobSeesOnline = waitForUserPresence(bob.socket, aliceId);
      alice.socket.emit(REALTIME_EVENTS.PRESENCE_ACTIVITY, { active: true });
      const onlineUpdate = await bobSeesOnline;
      expect(onlineUpdate.user.id).toBe(aliceId);
      expect(onlineUpdate.status).toBe('online');
    });
  },
);
