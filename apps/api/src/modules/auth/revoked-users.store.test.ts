import { Redis } from 'ioredis';
import { afterEach, describe, expect, it, vi } from 'vitest';

process.env.JWT_SECRET ??= 'test-secret-test-secret-test-secret-123';

const { RevokedUsersStore } = await import('./revoked-users.store.js');

/** Запасная проверка статуса при недоступном Redis (AUD-006). */
function repositoryWith(status: 'active' | 'deactivated') {
  return { findProfileById: vi.fn(async () => ({ status })) };
}

function makeStore(redis: Record<string, unknown>, repository = repositoryWith('active')) {
  const logger = { setContext: vi.fn(), error: vi.fn() };
  return {
    store: new RevokedUsersStore(
      { status: 'ready', ...redis } as never,
      logger as never,
      repository as never,
    ),
    logger,
    repository,
  };
}

/** Стоп-лист уволенных (#333): токен, выданный до деактивации, отвергается. */
describe('RevokedUsersStore', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('revoke: момент + запас 5 с, только вперёд (скрипт max), TTL access + 60 с', async () => {
    const evalFn = vi.fn(async () => 1);
    const { store } = makeStore({ eval: evalFn });
    await store.revoke('u1', new Date('2026-10-19T10:00:00.900Z'));
    const [script, keys, key, seconds, ttl] = evalFn.mock.calls[0] as unknown as [
      string,
      number,
      string,
      string,
      string,
    ];
    expect(script).toContain('> cur');
    expect(keys).toBe(1);
    expect(key).toBe('nodus:auth:revoked-before:u1');
    expect(Number(seconds)).toBe(Date.UTC(2026, 9, 19, 10) / 1000 + 5);
    expect(Number(ttl)).toBeGreaterThan(60);

    // UUID верхнего регистра пишется в канонический ключ (#101).
    await store.revoke('UPPER-1');
    const upperKey = (
      evalFn.mock.calls[1] as unknown as [string, number, string, string, string]
    )[2];
    expect(upperKey).toBe('nodus:auth:revoked-before:upper-1');
  });

  it('revoke при неготовом Redis — ошибка (диспетчер повторит), не зависание', async () => {
    const { store } = makeStore({ status: 'reconnecting', eval: vi.fn() });
    await expect(store.revoke('u1')).rejects.toThrow(/не готов/);
  });

  it('токен выдан до/в момент — отозван; после (повторная активация) — нет', async () => {
    const { store } = makeStore({ get: vi.fn(async () => '1000') });
    expect(await store.isRevoked('u1', 999)).toBe(true);
    expect(await store.isRevoked('u1', 1000)).toBe(true);
    expect(await store.isRevoked('u1', 1001)).toBe(false);
    expect(await store.isRevoked('u1', undefined)).toBe(true);
  });

  it('записи нет — не отозван', async () => {
    const { store } = makeStore({ get: vi.fn(async () => null) });
    expect(await store.isRevoked('u1', 1)).toBe(false);
  });

  it('Redis не готов — запасная проверка: деактивированный отозван', async () => {
    const repository = repositoryWith('deactivated');
    const { store } = makeStore({ status: 'reconnecting', get: vi.fn() }, repository);

    expect(await store.isRevoked('u1', 1)).toBe(true);
    expect(repository.findProfileById).toHaveBeenCalledWith('u1');
  });

  it('Redis не готов — активный сотрудник проходит', async () => {
    const repository = repositoryWith('active');
    const { store } = makeStore({ status: 'reconnecting', get: vi.fn() }, repository);

    expect(await store.isRevoked('u1', 1)).toBe(false);
    expect(repository.findProfileById).toHaveBeenCalledWith('u1');
  });

  it('Redis и БД недоступны — fail-open: портал не встаёт', async () => {
    const repository = { findProfileById: vi.fn(async () => Promise.reject(new Error('pg down'))) };
    const { store } = makeStore({ status: 'reconnecting', get: vi.fn() }, repository);

    expect(await store.isRevoked('u1', 1)).toBe(false);
  });

  it('Redis завис (команда в очереди без ответа) — запасная проверка по таймауту, error один раз', async () => {
    const { store, logger } = makeStore({
      get: vi.fn(() => new Promise(() => undefined)),
    });
    const started = Date.now();
    expect(await store.isRevoked('u1', 1)).toBe(false);
    expect(await store.isRevoked('u1', 1)).toBe(false);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it('лог уровня error — не чаще раза в минуту', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-16T10:00:00.000Z'));
    const { store, logger } = makeStore({ status: 'reconnecting', get: vi.fn() });

    await store.isRevoked('u1', 1);
    await store.isRevoked('u1', 1);
    expect(logger.error).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date('2026-11-16T10:01:01.000Z'));
    await store.isRevoked('u1', 1);
    expect(logger.error).toHaveBeenCalledTimes(2);
  });

  it('настоящий ioredis к закрытому порту (настройки общего клиента) — guard не висит', async () => {
    const redis = new Redis('redis://127.0.0.1:1', {
      maxRetriesPerRequest: null,
      enableReadyCheck: true,
      retryStrategy: () => 1_000,
    });
    try {
      const logger = { setContext: vi.fn(), error: vi.fn() };
      const store = new RevokedUsersStore(
        redis as never,
        logger as never,
        repositoryWith('active') as never,
      );
      const started = Date.now();
      expect(await store.isRevoked('u1', 1)).toBe(false);
      expect(Date.now() - started).toBeLessThan(1_000);
      await expect(store.revoke('u1')).rejects.toThrow();
    } finally {
      redis.disconnect();
    }
  });

  it('W1-03/W1-04: revoke(marginSeconds: -1), revokeSession и проверка sid через MGET/БД', async () => {
    const set = vi.fn().mockResolvedValue('OK');
    const evalFn = vi.fn().mockResolvedValue(1);
    const mget = vi.fn().mockResolvedValue([null, '1']);
    const { store } = makeStore({ status: 'ready', set, eval: evalFn, mget });

    await store.revoke('USER-1', new Date(10_000), { marginSeconds: -1 });
    expect(evalFn).toHaveBeenCalledWith(
      expect.any(String),
      1,
      'nodus:auth:revoked-before:user-1',
      '9',
      expect.any(String),
    );

    await store.revokeSession('SID-1');
    expect(set).toHaveBeenCalledWith('nodus:auth:revoked-sid:sid-1', '1', 'EX', expect.any(Number));
    await expect(store.isRevoked('user-1', 1000, 'SID-1')).resolves.toBe(true);

    // Fallback на БД при падении Redis проверяет и session.revokedAt.
    const repo = {
      findProfileById: vi.fn(async () => ({ status: 'active' as const })),
      findSessionById: vi.fn(async () => ({ id: 'sid-1', revokedAt: new Date() })),
    };
    const { store: fallbackStore } = makeStore({ status: 'reconnecting', mget: vi.fn() }, repo);
    await expect(fallbackStore.isRevoked('user-1', 1000, 'sid-1')).resolves.toBe(true);
  });

  it('#2018: setAdminModeExp, setAdminModeOff и isAdminSessionValid (позитивный кэш + fallback БД + fail-closed)', async () => {
    const setFn = vi.fn().mockResolvedValue('OK');
    const getFn = vi
      .fn()
      .mockResolvedValueOnce('1700003600')
      .mockResolvedValueOnce('1700009999')
      .mockResolvedValueOnce('0')
      .mockResolvedValueOnce(null);
    const futureSec = Math.floor(Date.now() / 1000) + 1800;
    const repoHit = {
      findProfileById: vi.fn(),
      findSessionById: vi.fn(async () => ({
        id: 'sid-adm',
        revokedAt: null,
        adminElevatedUntil: new Date(futureSec * 1000),
      })),
    };
    const { store } = makeStore({ set: setFn, get: getFn }, repoHit);

    await store.setAdminModeExp('SID-ADM', 1700003600);
    expect(setFn).toHaveBeenCalledWith(
      'nodus:auth:admin-exp:sid-adm',
      '1700003600',
      'EX',
      expect.any(Number),
    );

    await store.setAdminModeOff('SID-ADM');
    expect(setFn).toHaveBeenLastCalledWith(
      'nodus:auth:admin-exp:sid-adm',
      '0',
      'EX',
      expect.any(Number),
    );

    const evalFn = vi.fn().mockResolvedValue(1);
    const { store: luaStore } = makeStore({ eval: evalFn });
    await luaStore.setAdminModeOffIfBefore('SID-ADM', 1700003600);
    expect(evalFn).toHaveBeenCalledWith(
      expect.stringContaining('tonumber(cur) <= tonumber(ARGV[1])'),
      1,
      'nodus:auth:admin-exp:sid-adm',
      '1700003600',
      expect.any(String),
    );

    // 1) Совпадение окна в Redis -> valid.
    await expect(store.isAdminSessionValid('sid-adm', 1700003600)).resolves.toEqual({
      valid: true,
      alreadyOff: false,
    });
    // 2) Старый adm-токен от предыдущего окна активации -> mismatch (нельзя воскресить!).
    await expect(store.isAdminSessionValid('sid-adm', 1700003600)).resolves.toEqual({
      valid: false,
      alreadyOff: false,
    });
    // 3) Явно выключен ('0') -> alreadyOff: true (без лишних записей).
    await expect(store.isAdminSessionValid('sid-adm', 1700003600)).resolves.toEqual({
      valid: false,
      alreadyOff: true,
    });
    // 4) Промах Redis (рестарт/очистка) -> fallback на БД с проверкой точного admExp + прогрев Redis.
    await expect(store.isAdminSessionValid('sid-adm', futureSec)).resolves.toEqual({
      valid: true,
      alreadyOff: false,
    });
    expect(repoHit.findSessionById).toHaveBeenCalledWith('sid-adm');

    // 5) Fallback на БД при истёкшей сессии -> fail-closed (alreadyOff: true).
    const repoExpired = {
      findProfileById: vi.fn(),
      findSessionById: vi.fn(async () => ({
        id: 'sid-adm',
        revokedAt: null,
        adminElevatedUntil: new Date(Date.now() - 1_000),
      })),
    };
    const { store: expiredFallback } = makeStore(
      { status: 'reconnecting', get: vi.fn() },
      repoExpired,
    );
    await expect(expiredFallback.isAdminSessionValid('sid-adm', futureSec)).resolves.toEqual({
      valid: false,
      alreadyOff: true,
    });

    // 6) Ошибка БД или отсутствие findSessionById -> fail-closed.
    const repoBroken = {
      findProfileById: vi.fn(),
      findSessionById: vi.fn(async () => Promise.reject(new Error('pg down'))),
    };
    const { store: brokenFallback } = makeStore(
      { status: 'reconnecting', get: vi.fn() },
      repoBroken,
    );
    await expect(brokenFallback.isAdminSessionValid('sid-adm', futureSec)).resolves.toEqual({
      valid: false,
      alreadyOff: true,
    });
  });
});
