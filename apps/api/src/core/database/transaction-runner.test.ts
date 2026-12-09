import { describe, expect, it, vi } from 'vitest';

import { TransactionRunner } from './transaction-runner.js';

function runnerWith($transaction: ReturnType<typeof vi.fn>) {
  return new TransactionRunner({ $transaction } as never);
}

describe('TransactionRunner.runRetryable (#1109)', () => {
  it('повторяет deadlock P2034 и возвращает результат второй попытки', async () => {
    const $transaction = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('deadlock'), { code: 'P2034' }))
      .mockImplementationOnce(async (fn: (tx: unknown) => Promise<unknown>) => fn({}));
    const runner = runnerWith($transaction);

    await expect(runner.runRetryable(async () => 'ok')).resolves.toBe('ok');
    expect($transaction).toHaveBeenCalledTimes(2);
  });

  it('ловит raw-ошибку PostgreSQL 40P01 из meta', async () => {
    const $transaction = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error('deadlock detected'), { meta: { code: '40P01' } }),
      )
      .mockImplementationOnce(async (fn: (tx: unknown) => Promise<unknown>) => fn({}));
    const runner = runnerWith($transaction);

    await expect(runner.runRetryable(async () => 1)).resolves.toBe(1);
    expect($transaction).toHaveBeenCalledTimes(2);
  });

  it('доменную ошибку не повторяет', async () => {
    const error = Object.assign(new Error('blocked'), { code: 'WORKFLOW_TRANSITION_BLOCKED' });
    const $transaction = vi.fn().mockRejectedValue(error);
    const runner = runnerWith($transaction);

    await expect(runner.runRetryable(async () => 'ok')).rejects.toBe(error);
    expect($transaction).toHaveBeenCalledTimes(1);
  });

  it('после исчерпания попыток пробрасывает последнюю ошибку', async () => {
    const error = Object.assign(new Error('deadlock'), { code: '40P01' });
    const $transaction = vi.fn().mockRejectedValue(error);
    const runner = runnerWith($transaction);

    await expect(runner.runRetryable(async () => 'ok', { attempts: 2 })).rejects.toBe(error);
    expect($transaction).toHaveBeenCalledTimes(2);
  });
});
