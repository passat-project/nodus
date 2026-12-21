import { describe, expect, it, vi } from 'vitest';

import { SecretBoxService } from '../../core/crypto/secret-box.service.js';
import { RefreshGraceCacheService } from './refresh-grace-cache.service.js';

/** Unit-тесты шифрованного grace-кэша ротации refresh-токена (W1-06). */
describe('RefreshGraceCacheService (W1-06)', () => {
  const secretBox = new SecretBoxService({
    SECRETS_ENCRYPTION_KEY: 'test-grace-cache-key-at-least-32-chars!!',
  });

  it('шифрует refreshToken при записи и расшифровывает при чтении', async () => {
    const store = new Map<string, string>();
    const redis = {
      status: 'ready',
      set: vi.fn(async (k: string, v: string) => {
        store.set(k, v);
        return 'OK';
      }),
      get: vi.fn(async (k: string) => store.get(k) ?? null),
    };
    const cache = new RefreshGraceCacheService(redis as never, secretBox);

    await cache.set('SID-1', 'prevHash', 'curHash', 'secret-refresh-token');
    const rawStored = [...store.values()][0]!;
    expect(rawStored).not.toContain('secret-refresh-token');

    const restored = await cache.get('sid-1', 'prevHash', 'curHash');
    expect(restored).toBe('secret-refresh-token');
  });

  it('переживает гонку PG-commit ↔ Redis-SET (успех на 2-й попытке) и fail-safe при недоступном Redis', async () => {
    const sealed = secretBox.seal('winner-tok');
    const redis = {
      status: 'ready',
      set: vi.fn().mockRejectedValue(new Error('redis down')),
      get: vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(sealed),
    };
    const cache = new RefreshGraceCacheService(redis as never, secretBox);

    // set не бросает при ошибке Redis
    await expect(cache.set('s1', 'p', 'c', 'tok')).resolves.toBeUndefined();
    // get дожидается появления ключа на 2-й попытке
    await expect(cache.get('s1', 'p', 'c')).resolves.toBe('winner-tok');
  });
});
