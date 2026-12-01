import { describe, expect, it, vi } from 'vitest';

import { LetterAttachmentsRepository } from './letter-attachments.repository.js';

describe('LetterAttachmentsRepository (#464)', () => {
  function makeRepo() {
    const prisma = {
      letterAttachment: {
        findFirst: vi.fn().mockResolvedValue({ id: 'att-1', letterId: 'l-1', fileId: 'f-1' }),
        create: vi.fn().mockResolvedValue({ id: 'att-2' }),
        delete: vi.fn().mockResolvedValue({ id: 'att-1' }),
        findMany: vi.fn(),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      letterParticipant: {
        findMany: vi.fn(),
      },
    };
    return { prisma, repo: new LetterAttachmentsRepository(prisma as never) };
  }

  it('findById, add, delete и deleteByRole вызывают Prisma с нужными фильтрами', async () => {
    const { prisma, repo } = makeRepo();

    await repo.findById('l-1', 'att-1');
    expect(prisma.letterAttachment.findFirst).toHaveBeenCalledWith({
      where: { id: 'att-1', letterId: 'l-1' },
    });

    await repo.add(prisma as never, {
      letterId: 'l-1',
      fileId: 'f-2',
      role: 'main',
      sortOrder: 0,
    });
    expect(prisma.letterAttachment.create).toHaveBeenCalledWith({
      data: { letterId: 'l-1', fileId: 'f-2', role: 'main', sortOrder: 0 },
    });

    await repo.delete(prisma as never, 'att-1');
    expect(prisma.letterAttachment.delete).toHaveBeenCalledWith({ where: { id: 'att-1' } });

    prisma.letterAttachment.findMany.mockResolvedValueOnce([{ id: 'a-old', fileId: 'f-old' }]);
    const removed = await repo.deleteByRole(prisma as never, 'l-1', 'main');
    expect(removed).toEqual(['f-old']);
    expect(prisma.letterAttachment.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['a-old'] } },
    });
  });

  it('visibilityByFile возвращает участников и discussionParticipants для исходящего письма', async () => {
    const { prisma, repo } = makeRepo();
    prisma.letterAttachment.findMany.mockResolvedValueOnce([
      {
        letter: {
          id: 'l-out',
          direction: 'outgoing',
          systemState: 'backlog',
          createdBy: 'u-author',
          registeredAt: null,
          deletedAt: null,
          confidential: false,
          registrarId: null,
          addresseeId: null,
          executorId: null,
          resolverId: null,
          signedById: null,
        },
      },
    ]);
    prisma.letterParticipant.findMany.mockResolvedValueOnce([
      { letterId: 'l-out', userId: 'u-member', role: 'participant' },
      { letterId: 'l-out', userId: 'u-round', role: 'round' },
    ]);

    const res = await repo.visibilityByFile('f-1');
    expect(res).toHaveLength(1);
    expect(res[0]!.participants).toEqual(['u-member', 'u-round']);
    expect(res[0]!.discussionParticipants).toEqual(['u-member']);
  });
});
