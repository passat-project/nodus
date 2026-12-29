import { describe, expect, it, vi } from 'vitest';

import { MembershipReaderProvider } from './membership-reader.provider.js';

describe('MembershipReaderProvider (#1624)', () => {
  it('conversationState возвращает тип, название и участников включая snoozed и lastFeedRead*', async () => {
    const readAt = new Date('2026-12-16T10:00:00.000Z');
    const feedReadAt = new Date('2026-12-16T09:30:00.000Z');
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ type: 'group', title: 'Проектный' }])
      .mockResolvedValueOnce([
        {
          user_id: 'u-1',
          muted: false,
          snoozed: true,
          following: true,
          last_read_seq: 12n,
          last_read_at: readAt,
          last_feed_read_seq: 8n,
          last_feed_read_at: feedReadAt,
        },
      ]);
    const provider = new MembershipReaderProvider({ $queryRaw: queryRaw } as never, {} as never);

    const state = await provider.conversationState('conv-1');
    expect(state).toEqual({
      type: 'group',
      title: 'Проектный',
      members: [
        {
          userId: 'u-1',
          muted: false,
          mutedUntil: null,
          muteMode: 'all',
          snoozed: true,
          following: true,
          lastReadSeq: 12,
          lastReadAt: '2026-12-16T10:00:00.000Z',
          lastFeedReadSeq: 8,
          lastFeedReadAt: '2026-12-16T09:30:00.000Z',
        },
      ],
    });
  });

  it('conversationState, memberState и threadWatcherIds исключают уволенных (#1686)', async () => {
    const readAt = new Date('2026-12-16T10:00:00.000Z');
    const row = (user_id: string) => ({
      user_id,
      muted: false,
      snoozed: false,
      following: true,
      last_read_seq: 1n,
      last_read_at: readAt,
      last_feed_read_seq: 1n,
      last_feed_read_at: readAt,
    });
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ type: 'group', title: 'G' }])
      .mockResolvedValueOnce([row('u-active'), row('u-fired')])
      .mockResolvedValueOnce([row('u-fired')])
      .mockResolvedValueOnce([{ user_id: 'u-active' }, { user_id: 'u-fired' }]);
    const userProfiles = {
      filterActiveUserIds: vi.fn(async (ids: string[]) => ids.filter((id) => id !== 'u-fired')),
    };
    const provider = new MembershipReaderProvider(
      { $queryRaw: queryRaw } as never,
      {} as never,
      undefined,
      userProfiles as never,
    );

    const conv = await provider.conversationState('conv-1');
    expect(conv?.members.map((m) => m.userId)).toEqual(['u-active']);
    expect(await provider.memberState('conv-1', 'u-fired')).toBeNull();
    expect(await provider.threadWatcherIds('root-1')).toEqual(['u-active']);
  });

  it('memberState изолирует курсор треда из thread_reads при переданном threadRootId', async () => {
    const readAt = new Date('2026-12-16T12:00:00.000Z');
    const threadAt = new Date('2026-12-16T11:00:00.000Z');
    const memberRow = {
      user_id: 'u-2',
      muted: true,
      snoozed: false,
      following: false,
      last_read_seq: 42n,
      last_read_at: readAt,
      last_feed_read_seq: 40n,
      last_feed_read_at: readAt,
    };
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([memberRow])
      .mockResolvedValueOnce([memberRow])
      .mockResolvedValueOnce([{ last_read_seq: 15n, last_read_at: threadAt }])
      .mockResolvedValueOnce([memberRow])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    const provider = new MembershipReaderProvider({ $queryRaw: queryRaw } as never, {} as never);

    // Без threadRootId — возвращает lastFeedReadSeq/At и общий курсор.
    await expect(provider.memberState('conv-1', 'u-2')).resolves.toMatchObject({
      userId: 'u-2',
      lastReadSeq: 42,
      lastFeedReadSeq: 40,
    });
    // С threadRootId и строкой в thread_reads — подставляет курсор треда.
    await expect(provider.memberState('conv-1', 'u-2', 'root-1')).resolves.toMatchObject({
      lastReadSeq: 15,
      lastReadAt: '2026-12-16T11:00:00.000Z',
      lastFeedReadSeq: 40,
    });
    // С threadRootId без строки в thread_reads — курсор треда равен 0/null (тред не читали).
    await expect(provider.memberState('conv-1', 'u-2', 'root-2')).resolves.toMatchObject({
      lastReadSeq: 0,
      lastReadAt: null,
      lastFeedReadSeq: 40,
    });
    await expect(provider.memberState('conv-1', 'u-missing')).resolves.toBeNull();
  });

  it('threadReadCursors возвращает карту курсоров чтения треда по userId', async () => {
    const readAt = new Date('2026-12-16T11:30:00.000Z');
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ user_id: 'u-1', last_read_seq: 9n, last_read_at: readAt }]);
    const provider = new MembershipReaderProvider({ $queryRaw: queryRaw } as never, {} as never);

    const cursors = await provider.threadReadCursors('root-1');
    expect(cursors.get('u-1')).toEqual({
      lastReadSeq: 9,
      lastReadAt: '2026-12-16T11:30:00.000Z',
    });
    expect(cursors.get('u-2')).toBeUndefined();
  });

  it('conversationState подтягивает название задачи и письма, если conversations.title = NULL (#2021)', async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ type: 'task', title: null, task_id: 't-1', letter_id: null }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ type: 'letter', title: null, task_id: null, letter_id: 'l-1' }])
      .mockResolvedValueOnce([]);
    const taskChat = {
      refs: vi.fn(async () => [{ id: 't-1', title: 'Согласовать КР-2' }]),
    };
    const letterChat = {
      refs: vi.fn(async () => [{ id: 'l-1', subject: 'Ответ заказчику', regNumber: 'Исх-12' }]),
    };
    const provider = new MembershipReaderProvider(
      { $queryRaw: queryRaw } as never,
      taskChat as never,
      undefined,
      undefined,
      letterChat as never,
    );

    const taskState = await provider.conversationState('conv-task');
    expect(taskState?.title).toBe('Согласовать КР-2');

    const letterState = await provider.conversationState('conv-letter');
    expect(letterState?.title).toBe('Ответ заказчику');
  });
});
