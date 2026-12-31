import { describe, expect, it, vi } from 'vitest';
import { CHAT_EVENTS, DEFAULT_NOTIFICATION_CATEGORIES } from '@nodus/contracts';

import { UnreadAnchorsService } from './unread-anchors.service.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const CONV_ID = '22222222-2222-4222-8222-222222222222';
const MSG_ID = '33333333-3333-4333-8333-333333333333';
const ROOT_ID = '44444444-4444-4444-8444-444444444444';

function makeService() {
  const anchors = {
    listAnchors: vi.fn().mockResolvedValue({
      mentions: [{ messageId: MSG_ID, seq: 5, threadRootId: null }],
      reactions: [{ messageId: MSG_ID, seq: 5, threadRootId: null, count: 2 }],
      unreadReactionsCount: 2,
      unreadMentionsCount: 1,
    }),
    markReactionsRead: vi.fn().mockResolvedValue({ clearedCount: 2, unreadReactionsCount: 0 }),
    markMentionsRead: vi.fn().mockResolvedValue(0),
  };
  const conversations = {
    findMembership: vi.fn().mockResolvedValue({ conversationId: CONV_ID, userId: USER_ID }),
    findTaskId: vi.fn().mockResolvedValue(null),
    findLetterId: vi.fn().mockResolvedValue(null),
    findTypeAndPermissions: vi.fn().mockResolvedValue({ type: 'group', projectId: null }),
  };
  const tx = {};
  const txRunner = {
    run: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)),
  };
  const eventBus = { emit: vi.fn().mockResolvedValue(undefined) };
  const service = new UnreadAnchorsService(
    anchors as never,
    conversations as never,
    txRunner as never,
    eventBus as never,
  );
  return { service, anchors, conversations, eventBus, tx };
}

describe('UnreadAnchorsService (#1845)', () => {
  it('возвращает очередь якорей участнику и отклоняет не-участника с 404', async () => {
    const { service, conversations } = makeService();
    const result = await service.listAnchors(USER_ID, CONV_ID);
    expect(result.unreadReactionsCount).toBe(2);
    expect(result.unreadMentionsCount).toBe(1);

    conversations.findMembership.mockResolvedValueOnce(null);
    await expect(service.listAnchors(USER_ID, CONV_ID)).rejects.toThrow('Conversation not found');
    expect(DEFAULT_NOTIFICATION_CATEGORIES.reactions).toEqual({
      bell: false,
      push: false,
      taskbar: false,
    });
  });

  it('гасит реакции по messageIds и эмитит личное событие chat.reactions_read', async () => {
    const { service, anchors, eventBus, tx } = makeService();
    const res = await service.markReactionsRead(USER_ID, CONV_ID, { messageIds: [MSG_ID] });
    expect(res).toEqual({ clearedCount: 2, unreadReactionsCount: 0 });
    expect(anchors.markReactionsRead).toHaveBeenCalledWith(
      CONV_ID,
      USER_ID,
      { messageIds: [MSG_ID], all: undefined, threadRootId: null },
      tx,
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      tx,
      CHAT_EVENTS.REACTIONS_READ,
      {
        conversationId: CONV_ID,
        userId: USER_ID,
        messageIds: [MSG_ID],
        unreadReactionsCount: 0,
      },
      { actorId: USER_ID, aggregateType: 'conversation', aggregateId: CONV_ID },
    );
  });

  it('не эмитит событие при пустом messageIds-сбросе, но эмитит при all=true', async () => {
    const { service, anchors, eventBus } = makeService();
    anchors.markReactionsRead.mockResolvedValueOnce({ clearedCount: 0, unreadReactionsCount: 1 });
    await service.markReactionsRead(USER_ID, CONV_ID, { messageIds: [MSG_ID] });
    expect(eventBus.emit).not.toHaveBeenCalled();

    anchors.markReactionsRead.mockResolvedValueOnce({ clearedCount: 0, unreadReactionsCount: 0 });
    await service.markReactionsRead(USER_ID, CONV_ID, { all: true, threadRootId: ROOT_ID });
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      CHAT_EVENTS.REACTIONS_READ,
      expect.objectContaining({ all: true, threadRootId: ROOT_ID, unreadReactionsCount: 0 }),
      expect.anything(),
    );
  });

  it('сбрасывает упоминания и эмитит chat.mentions_read', async () => {
    const { service, anchors, eventBus, tx } = makeService();
    const res = await service.markMentionsRead(USER_ID, CONV_ID, { threadRootId: ROOT_ID });
    expect(res).toEqual({ unreadMentionsCount: 0 });
    expect(anchors.markMentionsRead).toHaveBeenCalledWith(CONV_ID, USER_ID, tx, ROOT_ID);
    expect(eventBus.emit).toHaveBeenCalledWith(
      tx,
      CHAT_EVENTS.MENTIONS_READ,
      {
        conversationId: CONV_ID,
        userId: USER_ID,
        threadRootId: ROOT_ID,
        unreadMentionsCount: 0,
      },
      { actorId: USER_ID, aggregateType: 'conversation', aggregateId: CONV_ID },
    );
  });
});
