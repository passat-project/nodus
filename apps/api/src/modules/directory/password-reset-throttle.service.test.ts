import { describe, expect, it, vi } from 'vitest';

import { PasswordResetThrottleService } from './password-reset-throttle.service.js';

function makeLogger() {
  return { setContext: vi.fn(), error: vi.fn() };
}

describe('PasswordResetThrottleService (#1486)', () => {
  it('пропускает до 10 запросов с одного IP и блокирует 11-й', async () => {
    let count = 0;
    const redis = {
      status: 'ready',
      eval: vi.fn<(...args: unknown[]) => Promise<number>>(async () => {
        count += 1;
        return count;
      }),
      set: vi.fn(),
    };
    const svc = new PasswordResetThrottleService(redis as never, makeLogger() as never);

    for (let i = 0; i < 10; i++) {
      expect(await svc.consumeIp('10.0.0.1')).toBe(true);
    }
    expect(await svc.consumeIp('10.0.0.1')).toBe(false);
    // Ключ Redis содержит только SHA-256, не сырой IP.
    const key = String(redis.eval.mock.calls[0]?.[2] ?? '');
    expect(key).toMatch(/^nodus:dir:pwd_reset_ip:[a-f0-9]{64}$/);
  });

  it('проверяет cooldown 120 с ДО часового капа, чтобы частые повторы не сжигали часовой лимит', async () => {
    const redis = {
      status: 'ready',
      set: vi.fn().mockResolvedValueOnce('OK').mockResolvedValueOnce(null),
      eval: vi.fn(async () => 1),
    };
    const svc = new PasswordResetThrottleService(redis as never, makeLogger() as never);

    expect(await svc.consumeEmail('  User@Passat.BY  ')).toBe(true);
    expect(await svc.consumeEmail('user@passat.by')).toBe(false);
    // Второй запрос отклонён по cooldown — часовой счётчик не инкрементировался.
    expect(redis.eval).toHaveBeenCalledTimes(1);
    const cdKey = String(redis.set.mock.calls[0]?.[0] ?? '');
    expect(cdKey).toMatch(/^nodus:dir:pwd_reset_cd:[a-f0-9]{64}$/);
    expect(cdKey).not.toContain('user@passat.by');
  });

  it('отклоняет 6-й запрос за час по email даже при свободном cooldown', async () => {
    const redis = {
      status: 'ready',
      set: vi.fn(async () => 'OK'),
      eval: vi.fn(async () => 6),
    };
    const svc = new PasswordResetThrottleService(redis as never, makeLogger() as never);

    expect(await svc.consumeEmail('user@passat.by')).toBe(false);
  });

  it('при падении Redis переключается на in-memory fallback и продолжает ограничивать IP и email', async () => {
    const redis = {
      status: 'ready',
      eval: vi.fn(async () => {
        throw new Error('ECONNREFUSED');
      }),
      set: vi.fn(async () => {
        throw new Error('ECONNREFUSED');
      }),
    };
    const logger = makeLogger();
    const svc = new PasswordResetThrottleService(redis as never, logger as never);

    for (let i = 0; i < 10; i++) {
      expect(await svc.consumeIp('192.168.1.50')).toBe(true);
    }
    expect(await svc.consumeIp('192.168.1.50')).toBe(false);

    expect(await svc.consumeEmail('ivanov@passat.by')).toBe(true);
    expect(await svc.consumeEmail('IVANOV@passat.by')).toBe(false);
    // Ошибка Redis логируется с троттлингом (1 раз за минуту, не на каждый запрос).
    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});
