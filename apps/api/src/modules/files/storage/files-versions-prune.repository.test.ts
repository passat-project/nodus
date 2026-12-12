import { describe, expect, it, vi } from 'vitest';

import type { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { FilesVersionsPruneRepository } from './files-versions-prune.repository.js';

describe('FilesVersionsPruneRepository (#1238)', () => {
  it('summarizeOldVersions возвращает число и размер промежуточных версий', async () => {
    const prisma = {
      $queryRaw: vi.fn().mockResolvedValue([{ cnt: 4n, bytes: 8192n }]),
    } as unknown as PrismaService;
    const repo = new FilesVersionsPruneRepository(prisma);
    expect(await repo.summarizeOldVersions()).toEqual({ count: 4, bytes: 8192 });
  });

  it('pruneOldVersionsInTx при отсутствии кандидатов возвращает пустой результат', async () => {
    const repo = new FilesVersionsPruneRepository({} as PrismaService);
    const tx = { $queryRaw: vi.fn().mockResolvedValue([]) } as unknown as TransactionClient;
    expect(await repo.pruneOldVersionsInTx(tx)).toEqual({
      keys: [],
      affectedCount: 0,
      freedBytes: 0,
    });
  });

  it('pruneOldVersionsInTx удаляет старые версии и дериваты, не трогая ключ актуальной версии', async () => {
    const repo = new FilesVersionsPruneRepository({} as PrismaService);
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'file-1', version: 3, key: 'files/current-v3' }]),
      fileVersion: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'ver-1', key: 'files/old-v1', size: 1000 },
          // Совпадающий с актуальным ключ не должен попасть в список удаления S3.
          { id: 'ver-2', key: 'files/current-v3', size: 2000 },
        ]),
        deleteMany: vi.fn().mockResolvedValue({ count: 2 }),
      },
      fileDerivative: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'der-1', key: 'files/old-v1-pdf', size: 500 },
          { id: 'der-2', key: null, size: 100 },
        ]),
        deleteMany: vi.fn().mockResolvedValue({ count: 2 }),
      },
    } as unknown as TransactionClient;

    const res = await repo.pruneOldVersionsInTx(tx);
    expect(res).toEqual({
      keys: ['files/old-v1', 'files/old-v1-pdf'],
      affectedCount: 2,
      freedBytes: 3600,
    });
    expect(tx.fileVersion.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['ver-1', 'ver-2'] } },
    });
    expect(tx.fileDerivative.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['der-1', 'der-2'] } },
    });
  });
});
