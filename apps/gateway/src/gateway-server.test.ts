import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Redis } from 'ioredis';

import { createGatewayServer, type GatewayServer } from './gateway-server.ts';
import type { MembershipStore, UserStatusReader } from './membership.ts';

/** /health отражает способность доставлять события (AUD-021, #866):
 *  нет соединения с Redis — 503/status unavailable, готов — 200/ok. */
describe('GET /health gateway (AUD-021)', () => {
  const servers: GatewayServer[] = [];

  afterEach(async () => {
    for (const server of servers.splice(0)) {
      await server.close();
    }
  });

  const store = {
    isMember: vi.fn(),
    memberIds: vi.fn(),
    userRef: vi.fn(),
    isActiveUser: vi.fn(),
  } as unknown as MembershipStore & UserStatusReader;

  async function startWithRedisStatus(
    status: string,
    options: { startFanout?: boolean; xgroupError?: Error } = {},
  ): Promise<string> {
    const redis = {
      status,
      xgroup: options.xgroupError
        ? vi.fn().mockRejectedValue(options.xgroupError)
        : vi.fn().mockResolvedValue('OK'),
      xreadgroup: vi.fn(() => new Promise(() => undefined)),
      xautoclaim: vi.fn().mockResolvedValue(['0-0', []]),
      xinfo: vi.fn().mockResolvedValue([]),
    } as unknown as Redis;
    const gateway = createGatewayServer({
      jwtSecret: 'test-secret-32-chars-aaaaaaaaaaaa',
      store,
      redis,
      isTokenRevoked: null,
    });
    servers.push(gateway);
    await new Promise<void>((resolve) => {
      gateway.httpServer.listen(0, '127.0.0.1', () => {
        resolve();
      });
    });
    if (options.startFanout) {
      await gateway.startFanout();
    }
    const port = (gateway.httpServer.address() as { port: number }).port;
    return `http://127.0.0.1:${port}/health`;
  }

  it('нет соединения с Redis — 503, status unavailable', async () => {
    const url = await startWithRedisStatus('reconnecting', { startFanout: true });

    const response = await fetch(url);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ status: 'unavailable' });
  });

  it('W1-14: fanout не стартовал или упал на ensureGroup (LOADING) — 503, не зомби 200', async () => {
    const notStarted = await startWithRedisStatus('ready', { startFanout: false });
    expect((await fetch(notStarted)).status).toBe(503);

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const loading = await startWithRedisStatus('ready', {
        startFanout: true,
        xgroupError: new Error('LOADING Redis is loading the dataset in memory'),
      });
      expect((await fetch(loading)).status).toBe(503);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('Redis готов, fanout стартовал, чтение не падало — 200, status ok', async () => {
    const url = await startWithRedisStatus('ready', { startFanout: true });

    const response = await fetch(url);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: 'ok' });
  });
});
