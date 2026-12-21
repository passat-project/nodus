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

    // 2 SQL-оператора в одной транзакции: advisory-локи по ключам + пакетный multi-row INSERT.
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(executeRaw).toHaveBeenCalledTimes(2);
  });

  it('дедуплицирует повторный (type, id) в одном батче, оставляя более свежую запись', async () => {
    const calls: unknown[] = [];
    const executeRaw = vi.fn(async (sql: unknown) => {
      calls.push(sql);
      return 1;
    });
    const prisma = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<void>) =>
        fn({ $executeRaw: executeRaw }),
      ),
    };
    const repo = new SearchIndexRepository(prisma as never);
    const older = new Date('2026-01-01T10:00:00Z');
    const newer = new Date('2026-01-01T11:00:00Z');
    const id = '00000000-0000-4000-8000-000000000099';
    const base = {
      type: 'task' as const,
      id,
      body: '',
      keywords: '',
      projectId: null,
      spaceId: null,
      conversationId: null,
      counterpartyId: null,
      authorId: null,
      participantIds: [],
      attachmentFileIds: [],
      confidential: false,
      registered: true,
      aclKind: 'task' as const,
      payload: {},
      sourceCreatedAt: older,
    };

    await repo.apply([
      { ...base, title: 'Свежая', sourceUpdatedAt: newer },
      { ...base, title: 'Устаревшая', sourceUpdatedAt: older },
    ]);

    expect(executeRaw).toHaveBeenCalledTimes(2);
    const sqlArg = calls[1] as { values?: unknown[] } | undefined;
    expect(sqlArg?.values).toContain('Свежая');
    expect(sqlArg?.values).not.toContain('Устаревшая');
  });
});
