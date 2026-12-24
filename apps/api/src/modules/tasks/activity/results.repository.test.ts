import { describe, expect, it, vi } from 'vitest';

import type { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { ResultsRepository } from './results.repository.js';

/** Создаёт мок Prisma-делегата `taskResult` для unit-тестирования `ResultsRepository`. */
function makePrismaMock() {
  return {
    taskResult: {
      findMany: vi.fn(async () => []),
      findFirst: vi.fn(async () => null),
      count: vi.fn(async () => 0),
      create: vi.fn(async ({ data }: { data: unknown }) => data),
      update: vi.fn(async ({ data }: { data: unknown }) => data),
    },
  };
}

describe('ResultsRepository (#1848)', () => {
  it('listPage фильтрует deletedAt: null, применяет курсор и запрашивает limit + 1', async () => {
    const prisma = makePrismaMock();
    const repo = new ResultsRepository(prisma as unknown as PrismaService);

    await repo.listPage('t1', { limit: 20 });
    expect(prisma.taskResult.findMany).toHaveBeenCalledWith({
      where: { taskId: 't1', deletedAt: null },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 21,
    });

    const cursorDate = new Date('2026-12-24T10:00:00.000Z');
    await repo.listPage('t1', { cursor: { createdAt: cursorDate, id: 'r-prev' }, limit: 10 });
    expect(prisma.taskResult.findMany).toHaveBeenLastCalledWith({
      where: {
        taskId: 't1',
        deletedAt: null,
        OR: [{ createdAt: { lt: cursorDate } }, { createdAt: cursorDate, id: { lt: 'r-prev' } }],
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 11,
    });
  });

  it('countByTask, findCurrent и findById поддерживают tx и фильтруют deletedAt: null', async () => {
    const prisma = makePrismaMock();
    const tx = makePrismaMock();
    const repo = new ResultsRepository(prisma as unknown as PrismaService);

    prisma.taskResult.count.mockResolvedValueOnce(5);
    await expect(repo.countByTask('t1')).resolves.toBe(5);
    expect(prisma.taskResult.count).toHaveBeenCalledWith({
      where: { taskId: 't1', deletedAt: null },
    });

    await repo.findCurrent('t1', tx as unknown as TransactionClient);
    expect(tx.taskResult.findFirst).toHaveBeenCalledWith({
      where: { taskId: 't1', deletedAt: null },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });

    await repo.findById('t1', 'r1', tx as unknown as TransactionClient);
    expect(tx.taskResult.findFirst).toHaveBeenLastCalledWith({
      where: { id: 'r1', taskId: 't1', deletedAt: null },
    });
  });

  it('create, update, softDelete и findReferencedFileIds корректно работают с fileIds и мягким удалением', async () => {
    const prisma = makePrismaMock();
    const tx = makePrismaMock();
    const repo = new ResultsRepository(prisma as unknown as PrismaService);

    await repo.create(tx as unknown as TransactionClient, {
      taskId: 't1',
      text: 'Готово',
      messageIds: [],
      attachmentIds: [],
      fileIds: ['f1'],
      authorId: 'u1',
    });
    expect(tx.taskResult.create).toHaveBeenCalledWith({
      data: {
        taskId: 't1',
        text: 'Готово',
        authorId: 'u1',
        messageIds: [],
        attachmentIds: [],
        fileIds: ['f1'],
      },
    });

    await repo.update(tx as unknown as TransactionClient, 'r1', {
      text: 'Обновлено',
      fileIds: ['f1', 'f2'],
      attachmentIds: ['a1'],
    });
    expect(tx.taskResult.update).toHaveBeenCalledWith({
      where: { id: 'r1' },
      data: {
        text: 'Обновлено',
        fileIds: ['f1', 'f2'],
        attachmentIds: ['a1'],
        updatedAt: expect.any(Date),
      },
    });

    await repo.softDelete(tx as unknown as TransactionClient, 'r1');
    expect(tx.taskResult.update).toHaveBeenLastCalledWith({
      where: { id: 'r1' },
      data: { deletedAt: expect.any(Date) },
    });

    tx.taskResult.findMany.mockResolvedValueOnce([
      { fileIds: ['f1', 42, 'f2'], messageIds: [], attachmentIds: [] },
      { fileIds: [], messageIds: [], attachmentIds: ['f3'] },
      { fileIds: null, messageIds: [], attachmentIds: [] },
    ] as never);
    const refs = await repo.findReferencedFileIds('t1', tx as unknown as TransactionClient, 'r1');
    expect(refs).toEqual(new Set(['f1', 'f2', 'f3']));
    expect(tx.taskResult.findMany).toHaveBeenCalledWith({
      where: { taskId: 't1', deletedAt: null, id: { not: 'r1' } },
      select: { fileIds: true, messageIds: true, attachmentIds: true },
    });
  });
});
