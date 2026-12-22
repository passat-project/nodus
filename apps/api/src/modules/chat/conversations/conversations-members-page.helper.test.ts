import { describe, expect, it, vi } from 'vitest';

import {
  queryConversationTypeAndPermissions,
  queryMembersPage,
} from './conversations-members-page.helper.js';

/**
 * Юнит-тесты SQL-хелперов страницы участников (в т.ч. фильтров уволенных #1686)
 * и чтения метаданных беседы (`conversations-members-page.helper.ts`).
 */
describe('queryMembersPage (#1686)', () => {
  it('добавляет условия поиска, белого/чёрного списка и keyset-курсора', async () => {
    const queryRaw = vi.fn<
      (query: { text?: string; strings?: readonly string[] }) => Promise<never[]>
    >(async () => []);
    await queryMembersPage(
      { $queryRaw: queryRaw } as never,
      '00000000-0000-4000-8000-000000000001',
      {
        limit: 20,
        searchUserIds: ['00000000-0000-4000-8000-000000000011'],
        includeUserIds: ['00000000-0000-4000-8000-000000000012'],
        excludeUserIds: ['00000000-0000-4000-8000-000000000013'],
        cursor: {
          rank: 1,
          joinedAt: '2026-09-01T09:00:00.000000Z',
          userId: '00000000-0000-4000-8000-000000000014',
        },
      },
    );
    expect(queryRaw).toHaveBeenCalledTimes(1);
    const sqlArg = queryRaw.mock.calls[0]?.[0];
    const sqlText = sqlArg?.text ?? sqlArg?.strings?.join('?') ?? '';
    expect(sqlText).toContain('user_id = ANY(');
    expect(sqlText).toContain('user_id <> ALL(');
  });

  it('не добавляет исключение при пустом excludeUserIds', async () => {
    const queryRaw = vi.fn<
      (query: { text?: string; strings?: readonly string[] }) => Promise<never[]>
    >(async () => []);
    await queryMembersPage(
      { $queryRaw: queryRaw } as never,
      '00000000-0000-4000-8000-000000000001',
      { limit: 20, excludeUserIds: [] },
    );
    const sqlArg = queryRaw.mock.calls[0]?.[0];
    const sqlText = sqlArg?.text ?? sqlArg?.strings?.join('?') ?? '';
    expect(sqlText).not.toContain('ALL(');
  });
});

describe('queryConversationTypeAndPermissions', () => {
  it('маппит найденную строку snake_case в camelCase', async () => {
    const queryRaw = vi.fn(async () => [
      {
        id: 'c-1',
        type: 'group',
        system_key: null,
        permissions: { post: 'member' },
        project_id: 'p-1',
        task_id: null,
        letter_id: 'l-1',
      },
    ]);
    const result = await queryConversationTypeAndPermissions(
      { $queryRaw: queryRaw } as never,
      'c-1',
    );
    expect(result).toEqual({
      id: 'c-1',
      type: 'group',
      systemKey: null,
      permissions: { post: 'member' },
      projectId: 'p-1',
      taskId: null,
      letterId: 'l-1',
    });
  });

  it('возвращает null, если беседа не найдена', async () => {
    const queryRaw = vi.fn(async () => []);
    const result = await queryConversationTypeAndPermissions(
      { $queryRaw: queryRaw } as never,
      'missing',
    );
    expect(result).toBeNull();
  });
});
