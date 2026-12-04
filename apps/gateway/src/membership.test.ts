import { EventEmitter } from 'node:events';

import { describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  poolOptions: [] as Record<string, unknown>[],
  poolInstances: [] as Array<EventEmitter & { end: ReturnType<typeof vi.fn> }>,
}));

vi.mock('pg', async () => {
  const { EventEmitter: Emitter } = await import('node:events');
  class MockPool extends Emitter {
    end = vi.fn(async () => undefined);
    constructor(options: Record<string, unknown>) {
      super();
      hoisted.poolOptions.push(options);
      hoisted.poolInstances.push(this);
    }
  }
  return { Pool: MockPool };
});

import { PgMembershipStore } from './membership.js';

describe('PgMembershipStore', () => {
  it('регистрирует обработчик error на pg.Pool и задаёт таймауты, не роняя процесс', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const store = new PgMembershipStore('postgres://user:pass@127.0.0.1:5432/nodus');
      const pool = hoisted.poolInstances.at(-1);
      const opts = hoisted.poolOptions.at(-1);

      expect(opts).toMatchObject({
        connectionTimeoutMillis: 5_000,
        statement_timeout: 5_000,
      });
      expect(pool?.listenerCount('error')).toBeGreaterThan(0);

      // Событие error на idle-клиенте не должно выбрасывать Unhandled 'error' event.
      expect(() => pool?.emit('error', new Error('terminating connection'))).not.toThrow();
      expect(errorSpy).toHaveBeenCalled();

      await store.close();
    } finally {
      errorSpy.mockRestore();
    }
  });
});
