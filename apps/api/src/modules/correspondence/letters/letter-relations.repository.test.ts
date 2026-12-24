import { describe, expect, it, vi } from 'vitest';

import { LetterRelationsRepository } from './letter-relations.repository.js';

/** Unit-тесты графовых операций связей писем (advisory lock и рекурсивный CTE, W2-20). */
describe('LetterRelationsRepository (W2-20)', () => {
  it('lockRelationGraph вызывает $executeRaw с pg_advisory_xact_lock', async () => {
    const repo = new LetterRelationsRepository({} as never);
    const tx = { $executeRaw: vi.fn(async () => 0) };
    await repo.lockRelationGraph(tx as never);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it('reaches возвращает true на самосвязи без SQL и делегирует граф в $queryRaw', async () => {
    const repo = new LetterRelationsRepository({} as never);
    const tx = { $queryRaw: vi.fn(async () => [{ hit: 1 }]) };

    expect(await repo.reaches(tx as never, 'id-a', 'id-a')).toBe(true);
    expect(tx.$queryRaw).not.toHaveBeenCalled();

    expect(await repo.reaches(tx as never, 'id-a', 'id-b')).toBe(true);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);

    tx.$queryRaw.mockResolvedValueOnce([]);
    expect(await repo.reaches(tx as never, 'id-a', 'id-c')).toBe(false);
  });
});
