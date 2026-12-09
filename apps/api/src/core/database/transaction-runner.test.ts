import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { isRetryableTransactionError, TransactionRunner } from './transaction-runner.js';

/** Фабрика `TransactionRunner` с поддельным `$transaction`. */
function runnerWith($transaction: ReturnType<typeof vi.fn>) {
  return new TransactionRunner({ $transaction } as never);
}

describe('TransactionRunner.runRetryable (#1109)', () => {
  it('повторяет deadlock P2034, логирует warn и возвращает результат второй попытки', async () => {
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const $transaction = vi
        .fn()
        .mockRejectedValueOnce(Object.assign(new Error('deadlock'), { code: 'P2034' }))
        .mockImplementationOnce(async (fn: (tx: unknown) => Promise<unknown>) => fn({}));
      const runner = runnerWith($transaction);

      await expect(runner.runRetryable(async () => 'ok', { baseDelayMs: 0 })).resolves.toBe('ok');
      expect($transaction).toHaveBeenCalledTimes(2);
      expect(warnSpy).toHaveBeenCalledTimes(1);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('ловит raw-ошибку PostgreSQL 40P01 из meta', async () => {
    const $transaction = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error('deadlock detected'), { meta: { code: '40P01' } }),
      )
      .mockImplementationOnce(async (fn: (tx: unknown) => Promise<unknown>) => fn({}));
    const runner = runnerWith($transaction);

    await expect(runner.runRetryable(async () => 1, { baseDelayMs: 0 })).resolves.toBe(1);
    expect($transaction).toHaveBeenCalledTimes(2);
  });

  it('ловит raw-ошибки Prisma 7 + @prisma/adapter-pg (40P01, 40001, TransactionWriteConflict)', async () => {
    const pg40P01 = Object.assign(new Error('raw query failed'), {
      code: 'P2010',
      meta: {
        driverAdapterError: {
          cause: { originalCode: '40P01', kind: 'TransactionWriteConflict' },
        },
      },
    });
    const pg40001 = Object.assign(new Error('serialization failure'), {
      code: 'P2010',
      meta: {
        driverAdapterError: {
          cause: { originalCode: '40001', kind: 'QueryInterpretationError' },
        },
      },
    });
    const nonRetryable = Object.assign(new Error('unique violation'), {
      code: 'P2010',
      meta: {
        driverAdapterError: {
          cause: { originalCode: '23505', kind: 'UniqueConstraintViolation' },
        },
      },
    });
    expect(isRetryableTransactionError(pg40P01)).toBe(true);
    expect(isRetryableTransactionError(pg40001)).toBe(true);
    expect(isRetryableTransactionError(nonRetryable)).toBe(false);

    const $transaction = vi
      .fn()
      .mockRejectedValueOnce(pg40P01)
      .mockRejectedValueOnce(pg40001)
      .mockImplementationOnce(async (fn: (tx: unknown) => Promise<unknown>) => fn({}));
    const runner = runnerWith($transaction);

    await expect(
      runner.runRetryable(async () => 'retried', { attempts: 3, baseDelayMs: 0 }),
    ).resolves.toBe('retried');
    expect($transaction).toHaveBeenCalledTimes(3);
  });

  it('некорректное attempts (NaN/Infinity/<=0) безопасно сводится к 1 попытке', async () => {
    const error = Object.assign(new Error('deadlock'), { code: 'P2034' });
    for (const badAttempts of [Number.NaN, Number.POSITIVE_INFINITY, 0, -2]) {
      const $transaction = vi.fn().mockRejectedValue(error);
      const runner = runnerWith($transaction);

      await expect(
        runner.runRetryable(async () => 'ok', { attempts: badAttempts, baseDelayMs: 0 }),
      ).rejects.toBe(error);
      expect($transaction).toHaveBeenCalledTimes(1);
    }
  });

  it('доменную ошибку не повторяет', async () => {
    const error = Object.assign(new Error('blocked'), { code: 'WORKFLOW_TRANSITION_BLOCKED' });
    const $transaction = vi.fn().mockRejectedValue(error);
    const runner = runnerWith($transaction);

    await expect(runner.runRetryable(async () => 'ok', { baseDelayMs: 0 })).rejects.toBe(error);
    expect($transaction).toHaveBeenCalledTimes(1);
  });

  it('после исчерпания попыток пробрасывает последнюю ошибку', async () => {
    const error = Object.assign(new Error('deadlock'), { code: '40P01' });
    const $transaction = vi.fn().mockRejectedValue(error);
    const runner = runnerWith($transaction);

    await expect(
      runner.runRetryable(async () => 'ok', { attempts: 2, baseDelayMs: 0 }),
    ).rejects.toBe(error);
    expect($transaction).toHaveBeenCalledTimes(2);
  });
});
