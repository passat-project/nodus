import { describe, expect, it, vi } from 'vitest';

import { ConversationsRepository } from './conversations.repository.js';
import { buildConversationSearchSql } from './conversations-list.select.js';

describe('ConversationsRepository — читатель-решающий (#433)', () => {
  it('строка читателя помечается readerAccess, обычная — нет', async () => {
    const prisma = {
      $queryRaw: vi.fn(async () => [{ id: 'conv-1', role: 'member' }]),
    };
    const repository = new ConversationsRepository(prisma as never);
    await expect(repository.findListItemAsReader('conv-1', 'u-1')).resolves.toMatchObject({
      id: 'conv-1',
      readerAccess: true,
    });

    prisma.$queryRaw.mockResolvedValue([]);
    await expect(repository.findListItemAsReader('conv-1', 'u-1')).resolves.toBeNull();
  });

  it('задача и письмо беседы читаются через prisma или переданный tx', async () => {
    const findUnique = vi.fn(async () => ({ taskId: 'task-1' }));
    const repository = new ConversationsRepository({
      conversation: { findUnique },
    } as never);
    await expect(repository.findTaskId('conv-1')).resolves.toBe('task-1');
    findUnique.mockResolvedValue(null as never);
    await expect(repository.findTaskId('conv-2')).resolves.toBeNull();

    // При передаче `tx` запрос выполняется строго на клиенте транзакции.
    const txFindUnique = vi
      .fn()
      .mockResolvedValueOnce({ taskId: 'task-tx' })
      .mockResolvedValueOnce({ type: 'letter', letterId: 'letter-tx' });
    const tx = { conversation: { findUnique: txFindUnique } } as never;
    await expect(repository.findTaskId('conv-3', tx)).resolves.toBe('task-tx');
    await expect(repository.findLetterId('conv-4', tx)).resolves.toBe('letter-tx');
    expect(txFindUnique).toHaveBeenCalledTimes(2);
  });
});

describe('ConversationsRepository — поиск бесед по сущностям (#956)', () => {
  it('добавляет OR по task_id/letter_id только при непустых наборах', async () => {
    const queryRaw = vi.fn().mockResolvedValue([]);
    const repository = new ConversationsRepository({ $queryRaw: queryRaw } as never);

    await repository.listForUser('me-1', {
      limit: 10,
      searchTitle: 'ПП-123',
      searchUserIds: ['u-1'],
      searchTaskIds: ['task-1'],
      searchLetterIds: ['letter-1'],
    });

    const sql = queryRaw.mock.calls[0]?.[0] as unknown as { sql: string; values: unknown[] };
    expect(sql.sql).toContain('c.task_id = ANY');
    expect(sql.sql).toContain('c.letter_id = ANY');
    // Prisma.join инлайнит массивы параметрами — разворачиваем вложенность.
    expect(sql.values.flat(Infinity)).toEqual(expect.arrayContaining(['task-1', 'letter-1']));

    queryRaw.mockClear();
    await repository.listForUser('me-1', {
      limit: 10,
      searchTitle: 'ПП-123',
      searchUserIds: [],
      searchTaskIds: [],
      searchLetterIds: [],
    });
    const empty = queryRaw.mock.calls[0]?.[0] as unknown as { sql: string };
    expect(empty.sql).not.toContain('c.task_id = ANY');
    expect(empty.sql).not.toContain('c.letter_id = ANY');
  });

  it('в обычном списке скрывает пустой direct, но не применяет фильтр в поиске (#1595)', async () => {
    const queryRaw = vi.fn().mockResolvedValue([]);
    const repository = new ConversationsRepository({ $queryRaw: queryRaw } as never);

    await repository.listForUser('me-1', { limit: 10 });
    const sql = queryRaw.mock.calls[0]?.[0] as unknown as { sql: string };
    expect(sql.sql).toContain('cm.hidden = false');
    expect(sql.sql).toContain("c.type <> 'direct'");
    expect(sql.sql).toContain('c.user_min = c.user_max');
    expect(sql.sql).toContain("c.system_key IN ('company_general', 'company_news')");
    expect(sql.sql).toContain('d.conversation_id IS NOT NULL');
    expect(sql.sql).toContain('FROM messages vm');
    expect(sql.sql).toContain("vm.kind <> 'system'");
    expect(sql.sql).toContain('vm.deleted_at IS NULL');
    expect(sql.sql).toContain('NOT vm.obliterated');

    queryRaw.mockClear();
    await repository.listForUser('me-1', { limit: 10, searchTitle: 'Борис' });
    const searchSql = queryRaw.mock.calls[0]?.[0] as unknown as { sql: string };
    expect(searchSql.sql).not.toContain('cm.hidden = false');
    expect(searchSql.sql).not.toContain('FROM messages vm');
  });

  it('разделяет поиск на direct и member, сортирует direct выше и исключает зрителя из чужих бесед (#1196)', async () => {
    const queryRaw = vi.fn().mockResolvedValue([]);
    const repository = new ConversationsRepository({ $queryRaw: queryRaw } as never);

    await repository.listForUser('me-1', {
      limit: 10,
      searchTitle: 'Иванов',
      searchUserIds: ['u-2'],
      cursor: { at: '2026-12-01T10:00:00Z', id: 'conv-prev', rank: 0 },
    });

    const sql = queryRaw.mock.calls[0]?.[0] as unknown as { sql: string; values: unknown[] };
    expect(sql.sql).toContain('AS search_match');
    expect(sql.sql).toContain("c.type = 'direct'");
    expect(sql.sql).toContain("c.type <> 'direct'");
    expect(sql.sql).toContain('sm.user_id <>');
    expect(sql.sql).toContain('ORDER BY');
    expect(sql.sql).toContain('ASC,');
  });

  it('совпадение с названием «Избранное» добавляет свою беседу с собой в direct (#1800)', () => {
    const withNotes = buildConversationSearchSql('me-1', {
      searchTitle: 'Избранное',
      searchNotes: true,
    });
    expect(withNotes.where.sql).toContain("c.type = 'direct'");
    expect(withNotes.where.sql).toContain('c.user_min =');
    expect(withNotes.where.sql).toContain('c.user_max =');
    expect(withNotes.where.values.flat(Infinity)).toEqual(expect.arrayContaining(['me-1', 'me-1']));

    const withoutNotes = buildConversationSearchSql('me-1', { searchTitle: 'Избранное' });
    expect(withoutNotes.where.sql).not.toContain('c.user_min =');
    expect(withoutNotes.where.sql).not.toContain('c.user_max =');
  });
});

describe('ConversationsRepository — курсор списка участников (#1753)', () => {
  it('использует оператор > и возвращает joinedAtCursor с микросекундами под ORDER BY ASC', async () => {
    const queryRaw = vi.fn().mockResolvedValue([]);
    const repository = new ConversationsRepository({ $queryRaw: queryRaw } as never);

    await repository.listMembersPage('conv-1', {
      limit: 100,
      cursor: {
        rank: 2,
        joinedAt: '2026-12-01T10:00:00.123456Z',
        userId: '11111111-1111-4111-8111-111111111111',
      },
    });

    const sql = queryRaw.mock.calls[0]?.[0] as unknown as { sql: string };
    expect(sql.sql).toContain(') > (');
    expect(sql.sql).not.toContain(') < (');
    expect(sql.sql).toContain('AS "joinedAtCursor"');
    expect(sql.sql).not.toContain('SELECT joined_at');
    expect(sql.sql).toContain(
      "ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, joined_at, user_id",
    );
  });
});
