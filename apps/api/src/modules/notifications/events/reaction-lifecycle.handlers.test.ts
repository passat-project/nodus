import { describe, expect, it, vi } from 'vitest';
import { CHAT_EVENTS, NOTIFICATION_EVENTS, type DomainEvent } from '@nodus/contracts';

import {
  MentionsReadHandler,
  ReactionRemovedHandler,
  ReactionsReadHandler,
} from './reaction-lifecycle.handlers.js';
import { buildNotificationPath } from '../web-push-payload.js';

const AUTHOR_ID = '11111111-1111-4111-8111-111111111111';
const REACTOR_ID = '22222222-2222-4222-8222-222222222222';
const CONV_ID = '33333333-3333-4333-8333-333333333333';
const MSG_ID = '44444444-4444-4444-8444-444444444444';

function makeInfra() {
  const reactionsRepo = {
    deleteUnreadReaction: vi.fn().mockResolvedValue(['n-1']),
    markReactionsRead: vi.fn().mockResolvedValue(['n-2']),
    markMentionsRead: vi.fn().mockResolvedValue(['n-3']),
  };
  const tx = {};
  const txRunner = { run: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)) };
  const eventBus = { emit: vi.fn().mockResolvedValue(undefined) };
  const featureFlags = { isEnabled: vi.fn().mockResolvedValue(true) };
  return { reactionsRepo, txRunner, eventBus, featureFlags, tx };
}

describe('reaction-lifecycle.handlers (#1845)', () => {
  it('ReactionRemovedHandler удаляет непрочитанное уведомление и эмитит notification.read', async () => {
    const { reactionsRepo, txRunner, eventBus, featureFlags, tx } = makeInfra();
    const handler = new ReactionRemovedHandler(
      reactionsRepo as never,
      txRunner as never,
      eventBus as never,
      featureFlags as never,
    );

    const event: DomainEvent<{
      conversationId: string;
      messageId: string;
      emoji: string;
      userId: string;
      messageAuthorId: string;
    }> = {
      id: 'e-1',
      type: CHAT_EVENTS.REACTION_REMOVED,
      createdAt: '2026-12-30T10:00:00.000Z',
      aggregateType: 'conversation',
      aggregateId: CONV_ID,
      actorId: REACTOR_ID,
      payload: {
        conversationId: CONV_ID,
        messageId: MSG_ID,
        emoji: '👍',
        userId: REACTOR_ID,
        messageAuthorId: AUTHOR_ID,
      },
    };
    await handler.handle(event);

    expect(reactionsRepo.deleteUnreadReaction).toHaveBeenCalledWith(
      AUTHOR_ID,
      MSG_ID,
      REACTOR_ID,
      '👍',
      tx,
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      tx,
      NOTIFICATION_EVENTS.READ,
      {
        userId: AUTHOR_ID,
        sourceType: 'conversation',
        sourceId: CONV_ID,
        notificationIds: ['n-1'],
      },
      { actorId: REACTOR_ID, aggregateType: 'notification', aggregateId: CONV_ID },
    );
  });

  it('ReactionsReadHandler гасит строки chat.reaction и эмитит notification.read', async () => {
    const { reactionsRepo, txRunner, eventBus, featureFlags, tx } = makeInfra();
    const handler = new ReactionsReadHandler(
      reactionsRepo as never,
      txRunner as never,
      eventBus as never,
      featureFlags as never,
    );

    await handler.handle({
      id: 'e-2',
      type: CHAT_EVENTS.REACTIONS_READ,
      createdAt: '2026-12-30T10:01:00.000Z',
      aggregateType: 'conversation',
      aggregateId: CONV_ID,
      actorId: AUTHOR_ID,
      payload: { conversationId: CONV_ID, userId: AUTHOR_ID, messageIds: [MSG_ID] },
    });

    expect(reactionsRepo.markReactionsRead).toHaveBeenCalledWith(
      AUTHOR_ID,
      CONV_ID,
      { messageIds: [MSG_ID], all: undefined, threadRootId: null },
      tx,
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      tx,
      NOTIFICATION_EVENTS.READ,
      expect.objectContaining({ userId: AUTHOR_ID, notificationIds: ['n-2'] }),
      expect.anything(),
    );
  });

  it('MentionsReadHandler гасит chat.mention и молчит при выключенном фичефлаге', async () => {
    const { reactionsRepo, txRunner, eventBus, featureFlags, tx } = makeInfra();
    const handler = new MentionsReadHandler(
      reactionsRepo as never,
      txRunner as never,
      eventBus as never,
      featureFlags as never,
    );

    await handler.handle({
      id: 'e-3',
      type: CHAT_EVENTS.MENTIONS_READ,
      createdAt: '2026-12-30T10:02:00.000Z',
      aggregateType: 'conversation',
      aggregateId: CONV_ID,
      actorId: AUTHOR_ID,
      payload: { conversationId: CONV_ID, userId: AUTHOR_ID, threadRootId: null },
    });

    expect(reactionsRepo.markMentionsRead).toHaveBeenCalledWith(AUTHOR_ID, CONV_ID, null, tx);
    expect(eventBus.emit).toHaveBeenCalledWith(
      tx,
      NOTIFICATION_EVENTS.READ,
      expect.objectContaining({ userId: AUTHOR_ID, notificationIds: ['n-3'] }),
      expect.anything(),
    );

    featureFlags.isEnabled.mockResolvedValueOnce(false);
    eventBus.emit.mockClear();
    await handler.handle({
      id: 'e-4',
      type: CHAT_EVENTS.MENTIONS_READ,
      createdAt: '2026-12-30T10:03:00.000Z',
      aggregateType: 'conversation',
      aggregateId: CONV_ID,
      actorId: AUTHOR_ID,
      payload: { conversationId: CONV_ID, userId: AUTHOR_ID },
    });
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('buildNotificationPath добавляет ?message= для chat.reaction (лента и тред)', () => {
    expect(
      buildNotificationPath({
        source_type: 'conversation',
        source_id: CONV_ID,
        conversation_id: CONV_ID,
        thread_root_id: null,
        message_id: MSG_ID,
        kind: 'chat.reaction',
      }),
    ).toBe(`/chat/${CONV_ID}?message=${MSG_ID}`);
    expect(
      buildNotificationPath({
        source_type: 'conversation',
        source_id: CONV_ID,
        conversation_id: CONV_ID,
        thread_root_id: 'root-7',
        message_id: MSG_ID,
        kind: 'chat.reaction',
      }),
    ).toBe(`/chat/${CONV_ID}?thread=root-7&message=${MSG_ID}`);
  });
});
