import { afterEach, describe, expect, it, vi } from 'vitest';

import { RedisUnavailableError } from '../../../core/redis/redis-command.js';
import {
  acquireRedisLock,
  extendRedisLock,
  releaseRedisLock,
  startRedisLockHeartbeat,
} from './redis-lock.util.js';

/** Unit-тесты распределённого Redis-лока, продления TTL, heartbeat и memory fallback (#1709). */
describe('redis-lock.util (#1709)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('acquireRedisLock и releaseRedisLock работают через Redis и подавляют ошибки release', async () => {
    const redis = {
      status: 'ready',
      set: vi.fn().mockResolvedValueOnce('OK').mockResolvedValueOnce(null),
      eval: vi.fn().mockResolvedValueOnce(1).mockRejectedValueOnce(new Error('Redis down')),
    };

    const token = await acquireRedisLock(redis as never, 'lock:a', 30_000);
    expect(token).toEqual(expect.any(String));
    expect(redis.set).toHaveBeenCalledWith('lock:a', token, 'PX', 30_000, 'NX');

    await expect(acquireRedisLock(redis as never, 'lock:a', 30_000)).resolves.toBeNull();

    await expect(releaseRedisLock(redis as never, 'lock:a', token!)).resolves.toBeUndefined();
    expect(redis.eval).toHaveBeenCalledWith(
      expect.stringContaining("redis.call('del'"),
      1,
      'lock:a',
      token,
    );

    // Ошибка Redis при освобождении не пробрасывается наружу.
    await expect(releaseRedisLock(redis as never, 'lock:a', token!)).resolves.toBeUndefined();
  });

  it('extendRedisLock с Redis продлевает TTL через Lua и возвращает false при отказе', async () => {
    const redis = {
      status: 'ready',
      eval: vi
        .fn()
        .mockResolvedValueOnce(1)
        .mockResolvedValueOnce(0)
        .mockRejectedValueOnce(new Error('timeout')),
    };

    await expect(extendRedisLock(redis as never, 'lock:b', 'tok-1', 45_000)).resolves.toBe(true);
    expect(redis.eval).toHaveBeenCalledWith(
      expect.stringContaining("redis.call('pexpire'"),
      1,
      'lock:b',
      'tok-1',
      '45000',
    );

    await expect(extendRedisLock(redis as never, 'lock:b', 'tok-wrong', 45_000)).resolves.toBe(
      false,
    );
    await expect(extendRedisLock(redis as never, 'lock:b', 'tok-1', 45_000)).resolves.toBe(false);
  });

  it('memory fallback: acquire, extend, release и перехват после истечения TTL', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const key = 'lock:mem-1';

    const token = await acquireRedisLock(undefined, key, 10_000);
    expect(token).toEqual(expect.any(String));
    // Повторный захват активного лока возвращает null.
    await expect(acquireRedisLock(undefined, key, 10_000)).resolves.toBeNull();

    // Продление с чужим токеном или по неизвестному ключу отклоняется.
    await expect(extendRedisLock(undefined, key, 'other-token', 20_000)).resolves.toBe(false);
    await expect(extendRedisLock(undefined, 'lock:missing', token!, 20_000)).resolves.toBe(false);

    // Продление со своим токеном сдвигает expiresAt вперёд.
    vi.advanceTimersByTime(8_000);
    await expect(extendRedisLock(undefined, key, token!, 20_000)).resolves.toBe(true);

    // Спустя 10 с от исходного момента (но меньше новых 20 с) лок всё ещё занят.
    vi.advanceTimersByTime(5_000);
    await expect(acquireRedisLock(undefined, key, 10_000)).resolves.toBeNull();

    // Чужой токен не снимает лок; свой — освобождает сразу.
    await releaseRedisLock(undefined, key, 'wrong-token');
    await expect(acquireRedisLock(undefined, key, 10_000)).resolves.toBeNull();

    await releaseRedisLock(undefined, key, token!);
    const nextToken = await acquireRedisLock(undefined, key, 10_000);
    expect(nextToken).toEqual(expect.any(String));
    await releaseRedisLock(undefined, key, nextToken!);
  });

  it('startRedisLockHeartbeat запускает продление каждые ttlMs/3 (минимум 1 с) и останавливается через stop', async () => {
    vi.useFakeTimers();
    const redis = { status: 'ready', eval: vi.fn(async () => 1) };

    const stop = startRedisLockHeartbeat(redis as never, 'lock:hb', 'tok-hb', 60_000);

    // До истечения 20_000 мс продление не вызывается.
    await vi.advanceTimersByTimeAsync(19_999);
    expect(redis.eval).not.toHaveBeenCalled();

    // На 20_000 мс и 40_000 мс срабатывают плановые продления.
    await vi.advanceTimersByTimeAsync(1);
    expect(redis.eval).toHaveBeenCalledTimes(1);
    expect(redis.eval).toHaveBeenLastCalledWith(
      expect.stringContaining('pexpire'),
      1,
      'lock:hb',
      'tok-hb',
      '60000',
    );

    await vi.advanceTimersByTimeAsync(20_000);
    expect(redis.eval).toHaveBeenCalledTimes(2);

    // После вызова stop() таймер очищается и больше не продлевает лок.
    stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(redis.eval).toHaveBeenCalledTimes(2);
  });

  it('startRedisLockHeartbeat зажимает интервал снизу 1_000 мс и работает в memory fallback', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(2_000_000);
    const key = 'lock:mem-hb';

    const token = await acquireRedisLock(undefined, key, 1_500);
    expect(token).toEqual(expect.any(String));

    // Для ttlMs = 1_500 (1_500 / 3 = 500) фактический интервал ограничен минимумом 1_000 мс.
    const stop = startRedisLockHeartbeat(undefined, key, token!, 1_500);
    try {
      // На 999 мс продления ещё не было, на 1_000 мс и 2_000 мс лок продлён на 1_500 мс.
      await vi.advanceTimersByTimeAsync(1_000);
      await vi.advanceTimersByTimeAsync(1_000);
      // Суммарно прошло 2_000 мс (> исходных 1_500), но heartbeat на 1_000 и 2_000 удержал лок.
      await expect(acquireRedisLock(undefined, key, 5_000)).resolves.toBeNull();
    } finally {
      stop();
      await releaseRedisLock(undefined, key, token!);
    }
  });

  it('при status: reconnecting быстро отклоняет acquire и подавляет extend/release без зависания', async () => {
    const redis = { status: 'reconnecting', set: vi.fn(), eval: vi.fn() };
    await expect(acquireRedisLock(redis as never, 'lock:down', 10_000)).rejects.toBeInstanceOf(
      RedisUnavailableError,
    );
    await expect(extendRedisLock(redis as never, 'lock:down', 'tok-1', 10_000)).resolves.toBe(
      false,
    );
    await expect(releaseRedisLock(redis as never, 'lock:down', 'tok-1')).resolves.toBeUndefined();
    expect(redis.set).not.toHaveBeenCalled();
    expect(redis.eval).not.toHaveBeenCalled();
  });
});
