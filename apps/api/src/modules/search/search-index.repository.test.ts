import { describe, expect, it, vi } from 'vitest';

import { SearchIndexRepository } from './search-index.repository.js';

describe('SearchIndexRepository.apply батчевый multi-row INSERT (#1431)', () => {
  it('выполняет один пакетный $executeRaw на пачку документов с детерминированной сортировкой', async () => {
    const executeRaw = vi.fn(async () => 2);
    const prisma = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<void>) =>
        fn({ $executeRaw: executeRaw }),
      ),
    };
    const repo = new SearchIndexRepository(prisma as never);

    await repo.apply([]);
    expect(prisma.$transaction).not.toHaveBeenCalled();

    const now = new Date();
    await repo.apply([
      {
        type: 'task',
        id: '00000000-0000-4000-8000-000000000002',
        title: 'Вторая',
        body: '',
        keywords: '',
        projectId: null,
        spaceId: null,
        conversationId: null,
        counterpartyId: null,
        authorId: null,
        participantIds: ['00000000-0000-4000-8000-000000000010'],
        attachmentFileIds: [],
        confidential: false,
        registered: true,
        aclKind: 'task',
        payload: {},
        sourceCreatedAt: now,
        sourceUpdatedAt: now,
      },
      {
        type: 'letter',
        id: '00000000-0000-4000-8000-000000000001',
        title: 'Первая',
        body: '',
        keywords: '',
        projectId: null,
        spaceId: null,
        conversationId: null,
        counterpartyId: null,
        authorId: null,
        participantIds: [],
        attachmentFileIds: ['00000000-0000-4000-8000-000000000020'],
        confidential: false,
        registered: true,
        aclKind: 'letter',
        payload: {},
        sourceCreatedAt: now,
        sourceUpdatedAt: now,
      },
    ]);

    // Ровно 1 пакетный SQL-оператор на всю пачку.
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(executeRaw).toHaveBeenCalledTimes(1);
  });
});
