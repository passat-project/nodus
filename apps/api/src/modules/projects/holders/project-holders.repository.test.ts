import { describe, expect, it, vi } from 'vitest';

import { ProjectHoldersRepository } from './project-holders.repository.js';

describe('ProjectHoldersRepository (#1416)', () => {
  it('replaceHolders идемпотентно добавляет и удаляет только реальный дифф', async () => {
    const repo = new ProjectHoldersRepository({} as never);
    const tx = {
      projectActionHolder: {
        findMany: vi.fn().mockResolvedValue([
          { userId: 'u1', milestoneKey: '' },
          { userId: 'u2', milestoneKey: '' },
        ]),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    const diff = await repo.replaceHolders(tx as never, 'p1', ['u2', 'u3', 'u3']);
    expect(diff).toEqual({ added: ['u3'], removed: ['u1'], reset: [] });
    expect(tx.projectActionHolder.deleteMany).toHaveBeenCalledWith({
      where: { projectId: 'p1', userId: { in: ['u1'] } },
    });
    expect(tx.projectActionHolder.updateMany).not.toHaveBeenCalled();
    expect(tx.projectActionHolder.createMany).toHaveBeenCalledWith({
      data: [{ projectId: 'p1', userId: 'u3', milestoneKey: '' }],
      skipDuplicates: true,
    });
  });

  it('replaceHolders сбрасывает createdAt при смене milestoneKey у прежнего держателя', async () => {
    const repo = new ProjectHoldersRepository({} as never);
    const tx = {
      projectActionHolder: {
        findMany: vi.fn().mockResolvedValue([
          { userId: 'u1', milestoneKey: 'stage-1:m1' },
          { userId: 'u2', milestoneKey: 'stage-2:m2' },
        ]),
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        createMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    };

    // Для u1 ключ вехи сменился, для u2 остался прежним — updateMany вызывается только для u1.
    const diff = await repo.replaceHolders(tx as never, 'p1', ['u1', 'u2'], 'stage-2:m2');
    expect(diff).toEqual({ added: [], removed: [], reset: ['u1'] });
    expect(tx.projectActionHolder.updateMany).toHaveBeenCalledWith({
      where: { projectId: 'p1', userId: { in: ['u1'] } },
      data: { milestoneKey: 'stage-2:m2', createdAt: expect.any(Date) },
    });
    expect(tx.projectActionHolder.deleteMany).not.toHaveBeenCalled();
    expect(tx.projectActionHolder.createMany).not.toHaveBeenCalled();
  });

  it('heldProjectsMap, hasAny, liveAllPage, liveByWorkflowPage, projectIdsByUser и markViewed вызывают Prisma', async () => {
    const heldAt = new Date('2026-12-10T10:00:00Z');
    const prisma = {
      projectActionHolder: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce([{ projectId: 'p1', createdAt: heldAt }])
          .mockResolvedValueOnce([{ projectId: 'p2' }]),
        findFirst: vi.fn().mockResolvedValueOnce({ projectId: 'p1' }).mockResolvedValueOnce(null),
      },
      project: {
        findMany: vi.fn().mockResolvedValue([{ id: 'p1' }]),
      },
      projectView: {
        upsert: vi.fn().mockResolvedValue(undefined),
      },
      $queryRaw: vi
        .fn()
        .mockResolvedValue([{ action_required: 3, important: 1, normal: 2, quiet: 4 }]),
    };
    const repo = new ProjectHoldersRepository(prisma as never);

    expect([...(await repo.heldProjectsMap('u1', [])).entries()]).toEqual([]);
    expect([...(await repo.heldProjectsMap('u1', ['p1'])).entries()]).toEqual([['p1', heldAt]]);
    expect(await repo.projectIdsByUser('u1')).toEqual(['p2']);
    expect(await repo.hasAny()).toBe(true);
    expect(await repo.hasAny()).toBe(false);
    expect(await repo.liveAllPage(null, 50)).toEqual([{ id: 'p1' }]);
    expect(await repo.liveByWorkflowPage('w1', 'p0', 50)).toEqual([{ id: 'p1' }]);

    await repo.markViewed('p1', 'u1');
    expect(prisma.projectView.upsert).toHaveBeenCalledTimes(1);

    const summary = await repo.countSummary('u1', ['p1'], false, new Date('2026-12-10T00:00:00Z'));
    expect(summary).toEqual({
      actionRequired: 3,
      buckets: { urgent: 0, important: 1, normal: 2, quiet: 4 },
    });

    await repo.countSummary('u1', [], true, new Date('2026-12-10T00:00:00Z'));
    await repo.countSummary('u1', [], false, new Date('2026-12-10T00:00:00Z'));
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(3);
  });
});
