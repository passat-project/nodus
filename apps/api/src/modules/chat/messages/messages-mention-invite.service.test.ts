import { describe, expect, it, vi } from 'vitest';

import { MessagesService } from './messages.service.js';

const CONV_ID = '11111111-1111-4111-8111-111111111111';
const AUTHOR_ID = '22222222-2222-4222-8222-222222222222';
const OUTSIDER_ID = '33333333-3333-4333-8333-333333333333';
const TASK_ID = '44444444-4444-4444-8444-444444444444';
const LETTER_ID = '55555555-5555-4555-8555-555555555555';

/** Создаёт MessagesService с минимальными моками для проверки mentionInvite (#440). */
function makeService(conv: { type: string; taskId: string | null; letterId: string | null }) {
  const inserted = {
    id: '66666666-6666-4666-8666-666666666666',
    conversationId: CONV_ID,
    seq: 1n,
    authorId: AUTHOR_ID,
    clientMessageId: 'key-1',
    text: `Привет @[Пётр](user:${OUTSIDER_ID})`,
    replyToId: null,
    replySnapshot: null,
    threadRootId: null,
    fwd: null,
    urgent: false,
    mentionedUserIds: [],
    everMentionedUserIds: [],
    createdAt: new Date(),
  };
  const conversations = {
    findMembership: vi.fn().mockResolvedValue({ role: 'member' }),
    findTypeAndPermissions: vi.fn().mockResolvedValue({
      id: CONV_ID,
      type: conv.type,
      permissions: { post: 'member' },
      projectId: null,
      taskId: conv.taskId,
      letterId: conv.letterId,
    }),
    listMembers: vi.fn().mockResolvedValue([]),
    listMembersPage: vi.fn().mockResolvedValue([]),
  };
  const writes = {
    findExisting: vi.fn().mockResolvedValue(null),
    allocateSeqs: vi.fn().mockResolvedValue(1n),
    insertMessage: vi.fn().mockResolvedValue(inserted),
    claimAttachments: vi.fn().mockResolvedValue([]),
    touchLastMessageAt: vi.fn().mockResolvedValue(undefined),
  };
  const userProfiles = {
    filterActiveUserIds: vi.fn().mockResolvedValue([OUTSIDER_ID]),
    findRefs: vi
      .fn()
      .mockResolvedValue([{ id: OUTSIDER_ID, displayName: 'Петров Пётр', avatarUrl: null }]),
  };
  const taskChat = { canInviteObservers: vi.fn().mockResolvedValue(true) };
  const letterChat = { canInviteObservers: vi.fn().mockResolvedValue(false) };

  const service = new MessagesService(
    {} as never,
    writes as never,
    {} as never,
    {} as never,
    {} as never,
    conversations as never,
    { clearSnoozedForUser: vi.fn(), revealHidden: vi.fn() } as never,
    { clearDraft: vi.fn() } as never,
    { toFreshDto: vi.fn().mockResolvedValue({}) } as never,
    { run: (fn: (tx: unknown) => Promise<unknown>) => fn({}) } as never,
    { emit: vi.fn() } as never,
    userProfiles as never,
    { upsert: vi.fn() } as never,
    {} as never,
    {} as never,
    { applyMessageSent: vi.fn() } as never,
    {} as never,
    {} as never,
    taskChat as never,
    letterChat as never,
  );
  return { service, taskChat, letterChat };
}

describe('MessagesService.send — mentionInvite для задач и писем (#440)', () => {
  it('возвращает mentionInvite с canInvite=true для чата задачи', async () => {
    const { service, taskChat } = makeService({ type: 'task', taskId: TASK_ID, letterId: null });
    const res = await service.send(
      { id: AUTHOR_ID, permissions: [] },
      CONV_ID,
      { text: `Привет @[Пётр](user:${OUTSIDER_ID})`, attachmentIds: [] },
      'key-1',
    );
    expect(taskChat.canInviteObservers).toHaveBeenCalledWith(TASK_ID, {
      id: AUTHOR_ID,
      permissions: [],
    });
    expect(res.mentionInvite).toEqual({
      entityType: 'task',
      entityId: TASK_ID,
      users: [{ id: OUTSIDER_ID, displayName: 'Петров Пётр', avatarUrl: null }],
      canInvite: true,
    });
  });

  it('возвращает mentionInvite с canInvite=false для чата письма без права приглашения', async () => {
    const { service, letterChat } = makeService({
      type: 'letter',
      taskId: null,
      letterId: LETTER_ID,
    });
    const res = await service.send(
      { id: AUTHOR_ID, permissions: [] },
      CONV_ID,
      { text: `Привет @[Пётр](user:${OUTSIDER_ID})`, attachmentIds: [] },
      'key-2',
    );
    expect(letterChat.canInviteObservers).toHaveBeenCalledWith(LETTER_ID, {
      id: AUTHOR_ID,
      permissions: [],
    });
    expect(res.mentionInvite).toEqual({
      entityType: 'letter',
      entityId: LETTER_ID,
      users: [{ id: OUTSIDER_ID, displayName: 'Петров Пётр', avatarUrl: null }],
      canInvite: false,
    });
  });
});
