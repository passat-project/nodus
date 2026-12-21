import type { Redis } from 'ioredis';
import { describe, expect, it, vi } from 'vitest';

import { createTokenRevokedChecker, LocalRevocationCache } from './revoked.js';

/** Стоп-лист access-токенов gateway (#101): тот же ключ, что пишет API. */
describe('createTokenRevokedChecker', () => {
  const checker = (raw: string | null, options: { reject?: Error; hang?: boolean } = {}) => {
    const get = vi.fn(async () => {
      if (options.reject) throw options.reject;
      if (options.hang) return new Promise<string | null>(() => undefined);
      return raw;
    });
    return {
      get,
      check: createTokenRevokedChecker({ status: 'ready', get } as unknown as Redis),
    };
  };

  it('ключа нет — токен жив', async () => {
    const { get, check } = checker(null);
    await expect(check('USER-1', 1000)).resolves.toBe(false);
    expect(get).toHaveBeenCalledWith('nodus:auth:revoked-before:user-1');
  });

  it('iat не позже маркера — отозван; позже — жив', async () => {
    const { check } = checker('1005');
    await expect(check('user-1', 1005)).resolves.toBe(true);
    await expect(check('user-1', 1006)).resolves.toBe(false);
  });

  it('токен без iat при живом маркере — отозван', async () => {
    const { check } = checker('1005');
    await expect(check('user-1', undefined)).resolves.toBe(true);
  });

  it('Redis не ready — fail-open без команды', async () => {
    const get = vi.fn();
    const check = createTokenRevokedChecker({ status: 'reconnecting', get } as unknown as Redis);
    await expect(check('user-1', 1000)).resolves.toBe(false);
    expect(get).not.toHaveBeenCalled();
  });

  it('Redis ошибся или завис — fail-open за ≤300 мс, хендшейк не валится', async () => {
    await expect(checker(null, { reject: new Error('ECONNREFUSED') }).check('u1', 1)).resolves.toBe(
      false,
    );
    const started = Date.now();
    await expect(checker(null, { hang: true }).check('u1', 1)).resolves.toBe(false);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it('W1-04: проверяет отзыв одиночной сессии sid через MGET', async () => {
    const mget = vi.fn(async () => [null, '1']);
    const check = createTokenRevokedChecker({ status: 'ready', mget } as unknown as Redis);
    await expect(check('USER-1', 1000, 'SID-1')).resolves.toBe(true);
    expect(mget).toHaveBeenCalledWith(
      'nodus:auth:revoked-before:user-1',
      'nodus:auth:revoked-sid:sid-1',
    );
  });

  it('W1-07/W1-04: LocalRevocationCache немедленно блокирует отозванных userId и sid с TTL', () => {
    const cache = new LocalRevocationCache();
    const t0 = 1_000_000;
    cache.markUserRevoked('USER-1', 500, t0);
    cache.markSessionRevoked('SID-1', t0);

    expect(cache.isRevoked('user-1', 500, null, t0 + 1000)).toBe(true);
    expect(cache.isRevoked('user-1', 501, null, t0 + 1000)).toBe(false);
    expect(cache.isRevoked('user-2', 999, 'sid-1', t0 + 1000)).toBe(true);
    // В пределах 16 мин (TTL access-JWT + запас) watermark активен, после истечения очищается.
    expect(cache.isRevoked('user-1', 500, null, t0 + 61_000)).toBe(true);
    expect(cache.isRevoked('user-2', 999, 'sid-1', t0 + 61_000)).toBe(true);
    expect(cache.isRevoked('user-1', 500, null, t0 + 961_000)).toBe(false);
    expect(cache.isRevoked('user-2', 999, 'sid-1', t0 + 961_000)).toBe(false);
  });
});
