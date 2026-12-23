import { describe, expect, it, vi } from 'vitest';

import { isTransientPgError, withSavepoint } from './savepoint.js';

/** Unit-тесты SAVEPOINT-изоляции и классификации транзиентных PG-ошибок. */
describe('withSavepoint (DATA-16)', () => {
  it('выполняет SAVEPOINT и RELEASE SAVEPOINT при успехе', async () => {
    const sql: string[] = [];
    const tx = {
      $executeRawUnsafe: vi.fn(async (q: string) => {
        sql.push(q);
      }),
    };
    const res = await withSavepoint(tx as never, 'cell-1', async () => 'ok');
    expect(res).toBe('ok');
    expect(sql).toEqual(['SAVEPOINT cell_1', 'RELEASE SAVEPOINT cell_1']);
  });

  it('откатывает ROLLBACK TO SAVEPOINT и освобождает точку сохранения при ошибке', async () => {
    const sql: string[] = [];
    const tx = {
      $executeRawUnsafe: vi.fn(async (q: string) => {
        sql.push(q);
      }),
    };
    await expect(
      withSavepoint(tx as never, 'cell-2', async () => {
        throw new Error('PG constraint');
      }),
    ).rejects.toThrow('PG constraint');
    expect(sql).toEqual([
      'SAVEPOINT cell_2',
      'ROLLBACK TO SAVEPOINT cell_2',
      'RELEASE SAVEPOINT cell_2',
    ]);
  });

  it('распознаёт транзиентные ошибки блокировок, таймаутов и соединений PG/Prisma', () => {
    expect(isTransientPgError({ code: '40P01' })).toBe(true);
    expect(isTransientPgError({ code: '55P03' })).toBe(true);
    expect(isTransientPgError({ code: '40001' })).toBe(true);
    expect(isTransientPgError({ code: 'P2034' })).toBe(true);
    expect(isTransientPgError({ code: 'P2028' })).toBe(true);
    expect(isTransientPgError({ code: '57014' })).toBe(true);
    expect(isTransientPgError({ code: 'P1001' })).toBe(true);
    expect(isTransientPgError({ code: '57P01' })).toBe(true);
    expect(isTransientPgError({ meta: { code: '40P01' } })).toBe(true);
    expect(
      isTransientPgError({
        meta: { driverAdapterError: { cause: { kind: 'TransactionWriteConflict' } } },
      }),
    ).toBe(true);
    expect(isTransientPgError({ driverAdapterError: { cause: { originalCode: '55P03' } } })).toBe(
      true,
    );
    expect(isTransientPgError({ code: '23503' })).toBe(false);
    expect(isTransientPgError(new Error('обычная ошибка'))).toBe(false);
  });
});
