import { EventEmitter } from 'node:events';

import { describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  poolOptions: [] as Record<string, unknown>[],
  poolInstances: [] as Array<
    EventEmitter & { end: ReturnType<typeof vi.fn>; query: ReturnType<typeof vi.fn> }
  >,
}));

vi.mock('pg', async () => {
  const { EventEmitter: Emitter } = await import('node:events');
  class MockPool extends Emitter {
    end = vi.fn(async () => undefined);
    query = vi.fn(async () => ({ rows: [] }));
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

  it('кэширует memberIds с singleflight и сбрасывает при invalidateConversation (#1431)', async () => {
    const store = new PgMembershipStore('postgres://user:pass@127.0.0.1:5432/nodus');
    const pool = hoisted.poolInstances.at(-1)!;
    pool.query.mockResolvedValue({ rows: [{ user_id: 'u1' }, { user_id: 'u2' }] });

    const [a, b] = await Promise.all([store.memberIds('c1'), store.memberIds('c1')]);
    expect(a).toEqual(['u1', 'u2']);
    expect(b).toEqual(['u1', 'u2']);
    expect(pool.query).toHaveBeenCalledTimes(1);

    // Повторное чтение берёт из кэша.
    expect(await store.memberIds('c1')).toEqual(['u1', 'u2']);
    expect(pool.query).toHaveBeenCalledTimes(1);

    // Инвалидация при смене состава заставляет перечитать из БД.
    store.invalidateConversation('c1');
    expect(await store.memberIds('c1')).toEqual(['u1', 'u2']);
    expect(pool.query).toHaveBeenCalledTimes(2);
    await store.close();
  });

  it('userRef дедуплицирует параллельные запросы, а userRefs загружает батчем (#1431)', async () => {
    const store = new PgMembershipStore('postgres://user:pass@127.0.0.1:5432/nodus');
    const pool = hoisted.poolInstances.at(-1)!;
    pool.query.mockResolvedValueOnce({
      rows: [{ id: 'u1', display_name: 'Иван', avatar_url: null }],
    });

    const [r1, r2] = await Promise.all([store.userRef('u1'), store.userRef('u1')]);
    expect(r1?.displayName).toBe('Иван');
    expect(r2?.displayName).toBe('Иван');
    expect(pool.query).toHaveBeenCalledTimes(1);

    // userRefs берёт u1 из кэша, а u2+u3 грузит одним пакетным SELECT.
    pool.query.mockResolvedValueOnce({
      rows: [{ id: 'u2', display_name: 'Анна', avatar_url: '/a.png' }],
    });
    const map = await store.userRefs(['u1', 'u2', 'u3']);
    expect(pool.query).toHaveBeenCalledTimes(2);
    expect(map.get('u1')?.displayName).toBe('Иван');
    expect(map.get('u2')?.displayName).toBe('Анна');
    expect(map.has('u3')).toBe(false);

    // Повторный вызов userRefs не ходит в БД (в т.ч. кэширован отрицательный u3).
    const map2 = await store.userRefs(['u1', 'u2', 'u3']);
    expect(pool.query).toHaveBeenCalledTimes(2);
    expect(map2.size).toBe(2);
    await store.close();
  });

  it('isMemberForFanout проверяет членство через fanout-пул, не трогая joinPool (#1880)', async () => {
    const store = new PgMembershipStore('postgres://user:pass@127.0.0.1:5432/nodus');
    const joinPool = hoisted.poolInstances.at(-2)!;
    const fanoutPool = hoisted.poolInstances.at(-1)!;
    fanoutPool.query.mockResolvedValueOnce({ rows: [{ '?column?': 1 }] });

    expect(await store.isMemberForFanout('u1', 'c1')).toBe(true);
    expect(fanoutPool.query).toHaveBeenCalledTimes(1);
    expect(joinPool.query).not.toHaveBeenCalled();
    await store.close();
  });
});
