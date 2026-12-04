import { describe, expect, it, vi } from 'vitest';

import { withSavepoint } from './savepoint.js';

/** Unit-тесты SAVEPOINT-изоляции для батчевого пересчёта формул (DATA-16). */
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

  it('откатывает ROLLBACK TO SAVEPOINT при ошибке и пробрасывает её вызывающему', async () => {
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
    expect(sql).toEqual(['SAVEPOINT cell_2', 'ROLLBACK TO SAVEPOINT cell_2']);
  });
});
