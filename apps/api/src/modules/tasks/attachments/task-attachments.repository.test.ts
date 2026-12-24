import { describe, expect, it, vi } from 'vitest';

import type { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { TaskAttachmentsRepository } from './task-attachments.repository.js';

/** Создаёт мок Prisma-делегатов для тестирования репозитория вложений. */
function makePrismaMock() {
  return {
    taskAttachment: {
      findMany: vi.fn(async () => []),
      findFirst: vi.fn(async () => null),
      count: vi.fn(async () => 0),
      aggregate: vi.fn(async () => ({ _max: { sortOrder: null as number | null } })),
      create: vi.fn(async ({ data }: { data: unknown }) => data),
      updateMany: vi.fn(async () => ({ count: 0 })),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
    task: {
      findMany: vi.fn(async () => []),
    },
    $queryRaw: vi.fn(async () => []),
  };
}

describe('TaskAttachmentsRepository (#495)', () => {
  it('findByTask, findById и countByTask фильтруют detachedAt: null и поддерживают tx', async () => {
    const prisma = makePrismaMock();
    const tx = makePrismaMock();
    const repo = new TaskAttachmentsRepository(prisma as unknown as PrismaService);

    await repo.findByTask('t1');
    expect(prisma.taskAttachment.findMany).toHaveBeenCalledWith({
      where: { taskId: 't1', detachedAt: null, scope: 'card' },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });

    await repo.findById('t1', 'a1', tx as unknown as TransactionClient);
    expect(tx.taskAttachment.findFirst).toHaveBeenCalledWith({
      where: { id: 'a1', taskId: 't1', detachedAt: null },
    });

    prisma.taskAttachment.count.mockResolvedValueOnce(4);
    await expect(repo.countByTask('t1')).resolves.toBe(4);
    expect(prisma.taskAttachment.count).toHaveBeenCalledWith({
      where: { taskId: 't1', detachedAt: null, scope: 'card' },
    });
  });

  it('nextSortOrder возвращает 0 при отсутствии строк и max + 1 при наличии', async () => {
    const prisma = makePrismaMock();
    const repo = new TaskAttachmentsRepository(prisma as unknown as PrismaService);

    await expect(repo.nextSortOrder('t1')).resolves.toBe(0);

    prisma.taskAttachment.aggregate.mockResolvedValueOnce({ _max: { sortOrder: 5 } });
    await expect(repo.nextSortOrder('t1')).resolves.toBe(6);
  });

  it('create и detachById делегируют операции в переданную транзакцию', async () => {
    const prisma = makePrismaMock();
    const tx = makePrismaMock();
    tx.taskAttachment.updateMany.mockResolvedValueOnce({ count: 1 });
    const repo = new TaskAttachmentsRepository(prisma as unknown as PrismaService);

    const payload = { taskId: 't1', fileId: 'f1', uploadedById: 'u1', sortOrder: 0 };
    await expect(repo.create(payload, tx as unknown as TransactionClient)).resolves.toEqual(
      payload,
    );
    expect(tx.taskAttachment.create).toHaveBeenCalledWith({ data: payload });

    await expect(repo.detachById('a1', tx as unknown as TransactionClient)).resolves.toBe(1);
    expect(tx.taskAttachment.updateMany).toHaveBeenCalledWith({
      where: { id: 'a1', detachedAt: null },
      data: { detachedAt: expect.any(Date) },
    });
  });

  it('deleteByFileIds при пустом списке не ходит в БД, а при непустом удаляет батчем', async () => {
    const prisma = makePrismaMock();
    const repo = new TaskAttachmentsRepository(prisma as unknown as PrismaService);

    await expect(repo.deleteByFileIds([])).resolves.toBe(0);
    expect(prisma.taskAttachment.deleteMany).not.toHaveBeenCalled();

    prisma.taskAttachment.deleteMany.mockResolvedValueOnce({ count: 2 });
    await expect(repo.deleteByFileIds(['f1', 'f2'])).resolves.toBe(2);
    expect(prisma.taskAttachment.deleteMany).toHaveBeenCalledWith({
      where: { fileId: { in: ['f1', 'f2'] } },
    });
  });

  it('findFileIdsByTask, findFileIdsByProject, findByFile и findVisibleTaskIdsForFile формируют корректные запросы', async () => {
    const prisma = makePrismaMock();
    const repo = new TaskAttachmentsRepository(prisma as unknown as PrismaService);

    prisma.taskAttachment.findMany.mockResolvedValueOnce([
      { fileId: 'f1' },
      { fileId: 'f2' },
    ] as never);
    await expect(repo.findFileIdsByTask('t1')).resolves.toEqual(['f1', 'f2']);

    prisma.taskAttachment.findMany.mockResolvedValueOnce([
      { fileId: 'f1' },
      { fileId: 'f1' },
    ] as never);
    await expect(repo.findFileIdsByProject('p1')).resolves.toEqual(['f1']);

    prisma.taskAttachment.findMany.mockResolvedValueOnce([
      { fileId: 'f2' },
      { fileId: 'f2' },
      { fileId: 'f3' },
    ] as never);
    await expect(repo.findFileIdsByTaskType('type-1')).resolves.toEqual(['f2', 'f3']);
    expect(prisma.taskAttachment.findMany).toHaveBeenLastCalledWith({
      where: { task: { typeId: 'type-1' } },
      select: { fileId: true },
    });

    await repo.findByFile('f1');
    expect(prisma.taskAttachment.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { fileId: 'f1' } }),
    );

    prisma.task.findMany.mockResolvedValueOnce([{ id: 't1' }] as never);
    await expect(repo.findVisibleTaskIdsForFile('f1', { deletedAt: null })).resolves.toEqual([
      't1',
    ]);
    expect(prisma.task.findMany).toHaveBeenCalledWith({
      where: {
        AND: [{ attachments: { some: { fileId: 'f1', detachedAt: null } } }, { deletedAt: null }],
      },
      select: { id: true },
    });
  });

  it('findLiveByFileIds, findLiveFileIds, findAllByFileIdsForStorage и collectAllForStorage соблюдают фильтры', async () => {
    const prisma = makePrismaMock();
    const repo = new TaskAttachmentsRepository(prisma as unknown as PrismaService);

    await expect(repo.findLiveByFileIds([])).resolves.toEqual([]);
    await expect(repo.findLiveFileIds([])).resolves.toEqual(new Set());
    await expect(repo.findAllByFileIdsForStorage([])).resolves.toEqual([]);
    expect(prisma.taskAttachment.findMany).not.toHaveBeenCalled();

    await repo.findLiveByFileIds(['f1']);
    expect(prisma.taskAttachment.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { fileId: { in: ['f1'] }, detachedAt: null, task: { deletedAt: null } },
      }),
    );

    prisma.taskAttachment.findMany.mockResolvedValueOnce([{ fileId: 'f1' }] as never);
    await expect(repo.findLiveFileIds(['f1', 'f2'])).resolves.toEqual(new Set(['f1']));

    await repo.findAllByFileIdsForStorage(['f1']);
    expect(prisma.taskAttachment.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { fileId: { in: ['f1'] } },
        select: expect.objectContaining({
          task: {
            select: expect.objectContaining({ typeId: true }),
          },
        }),
      }),
    );

    await repo.collectAllForStorage();
    expect(prisma.taskAttachment.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          task: {
            select: expect.objectContaining({ typeId: true }),
          },
        }),
      }),
    );
  });

  it('findLiveByTaskAndFileIds и detachResultFilesByFileIds работают с файлами результатов (#1848)', async () => {
    const prisma = makePrismaMock();
    const tx = makePrismaMock();
    const repo = new TaskAttachmentsRepository(prisma as unknown as PrismaService);

    await expect(repo.findLiveByTaskAndFileIds('t1', [])).resolves.toEqual([]);
    await expect(
      repo.detachResultFilesByFileIds('t1', [], tx as unknown as TransactionClient),
    ).resolves.toEqual([]);
    expect(prisma.taskAttachment.findMany).not.toHaveBeenCalled();

    prisma.taskAttachment.findMany.mockResolvedValueOnce([
      { id: 'a1', fileId: 'f1', scope: 'result' },
    ] as never);
    await expect(repo.findLiveByTaskAndFileIds('t1', ['f1'])).resolves.toEqual([
      { id: 'a1', fileId: 'f1', scope: 'result' },
    ]);

    tx.taskAttachment.findMany.mockResolvedValueOnce([{ fileId: 'f1' }] as never);
    await expect(
      repo.detachResultFilesByFileIds('t1', ['f1'], tx as unknown as TransactionClient),
    ).resolves.toEqual(['f1']);
    expect(tx.taskAttachment.updateMany).toHaveBeenCalledWith({
      where: { taskId: 't1', fileId: { in: ['f1'] }, scope: 'result', detachedAt: null },
      data: { detachedAt: expect.any(Date) },
    });

    // Батч-чтение живых вложений для нескольких задач + выборка/уборка черновиков результатов.
    await expect(repo.findLiveByTasksAndFileIds([], ['f1'])).resolves.toEqual([]);
    prisma.taskAttachment.findMany.mockResolvedValueOnce([{ taskId: 't1', fileId: 'f1' }] as never);
    await expect(repo.findLiveByTasksAndFileIds(['t1'], ['f1'])).resolves.toEqual([
      { taskId: 't1', fileId: 'f1' },
    ]);

    prisma.taskAttachment.findMany.mockResolvedValueOnce([{ fileId: 'f2' }] as never);
    await expect(repo.findLiveResultFileIdsByTask('t1')).resolves.toEqual(['f2']);

    const cutoff = new Date('2026-12-20T00:00:00.000Z');
    prisma.$queryRaw.mockResolvedValueOnce([{ id: 'a2', taskId: 't1', fileId: 'f2' }] as never);
    await expect(repo.findStaleUnclaimedResultAttachments(cutoff)).resolves.toEqual([
      { id: 'a2', taskId: 't1', fileId: 'f2' },
    ]);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);

    await expect(repo.detachByIds([])).resolves.toBe(0);
    prisma.taskAttachment.updateMany.mockResolvedValueOnce({ count: 1 });
    await expect(repo.detachByIds(['a2'])).resolves.toBe(1);
  });
});
