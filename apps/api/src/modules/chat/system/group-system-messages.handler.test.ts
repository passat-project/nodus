import { CHAT_EVENTS, type DomainEvent } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { GroupSystemMessagesHandler } from './group-system-messages.handler.js';

function makeEvent(
  type: string,
  payload: Record<string, unknown>,
  actorId: string | null = 'u-actor',
): DomainEvent<Record<string, unknown>> {
  return {
    id: 'evt-1',
    type,
    payload,
    actorId,
    aggregateType: 'conversation',
    aggregateId: 'conv-1',
    createdAt: '2026-12-12T10:00:00.000Z',
  };
}

function setup(conv: { type: string; permissions: unknown; projectId: string | null } | null) {
  const systemMessages = { post: vi.fn().mockResolvedValue(true) };
  const conversations = { findTypeAndPermissions: vi.fn().mockResolvedValue(conv) };
  const messages = {
    findByIdInConversation: vi.fn().mockResolvedValue({
      id: 'm-pin',
      text: 'Согласовали с ГИПом @[Анна](user:00000000-0000-4000-8000-000000000002)',
      textFormat: 'plain',
      deletedAt: null,
      obliterated: false,
    }),
  };
  const userProfiles = {
    findRefs: vi.fn().mockResolvedValue([
      { id: 'u2', displayName: 'Винничек Полина', avatarUrl: null },
      { id: 'u3', displayName: 'Воронич Алина', avatarUrl: null },
    ]),
  };
  const handler = new GroupSystemMessagesHandler(
    systemMessages as never,
    conversations as never,
    messages as never,
    userProfiles as never,
  );
  return { handler, systemMessages, messages };
}

describe('GroupSystemMessagesHandler (#313, #733)', () => {
  it('в group пишет добавление пачкой, исключение, роль, переименование, фото и закрепление', async () => {
    const { handler, systemMessages } = setup({ type: 'group', permissions: {}, projectId: null });

    await handler.handle(
      makeEvent(CHAT_EVENTS.MEMBER_ADDED, {
        conversationId: 'conv-1',
        userIds: ['u-actor', 'u2', 'u3'],
        role: 'member',
      }),
    );
    expect(systemMessages.post).toHaveBeenLastCalledWith(
      expect.objectContaining({
        block: expect.objectContaining({
          event: 'chat_members_added',
          userNames: ['Винничек Полина', 'Воронич Алина'],
        }),
      }),
    );

    await handler.handle(
      makeEvent(CHAT_EVENTS.MEMBER_REMOVED, {
        conversationId: 'conv-1',
        userId: 'u2',
        actorId: 'u-actor',
      }),
    );
    expect(systemMessages.post).toHaveBeenLastCalledWith(
      expect.objectContaining({
        block: expect.objectContaining({
          event: 'chat_member_removed',
          userName: 'Винничек Полина',
        }),
      }),
    );

    await handler.handle(
      makeEvent(CHAT_EVENTS.MEMBER_ROLE_CHANGED, {
        conversationId: 'conv-1',
        userId: 'u2',
        role: 'admin',
        actorId: 'u-actor',
      }),
    );
    expect(systemMessages.post).toHaveBeenLastCalledWith(
      expect.objectContaining({
        block: expect.objectContaining({ event: 'chat_member_role_changed', role: 'admin' }),
      }),
    );

    await handler.handle(
      makeEvent(CHAT_EVENTS.MEMBER_REMOVED, {
        conversationId: 'conv-1',
        userId: 'u2',
        actorId: 'u2',
        left: true,
      }),
    );
    expect(systemMessages.post).toHaveBeenLastCalledWith(
      expect.objectContaining({
        actorId: 'u2',
        block: { kind: 'system', event: 'chat_member_left' },
      }),
    );

    await handler.handle(
      makeEvent(CHAT_EVENTS.MEMBER_ROLE_CHANGED, {
        conversationId: 'conv-1',
        userId: 'u2',
        role: 'owner',
        actorId: 'u-old-owner',
      }),
    );
    expect(systemMessages.post).toHaveBeenLastCalledWith(
      expect.objectContaining({
        actorId: '00000000-0000-0000-0000-000000000000',
        block: expect.objectContaining({
          event: 'chat_member_role_changed',
          role: 'owner',
          systemActor: true,
        }),
      }),
    );

    await handler.handle(
      makeEvent(CHAT_EVENTS.CONVERSATION_UPDATED, {
        conversationId: 'conv-1',
        title: 'Рабочая группа КР',
        avatarChanged: true,
        avatarAction: 'removed',
      }),
    );
    expect(systemMessages.post).toHaveBeenCalledWith(
      expect.objectContaining({
        suffix: 'title',
        block: expect.objectContaining({ event: 'chat_renamed', title: 'Рабочая группа КР' }),
      }),
    );
    expect(systemMessages.post).toHaveBeenCalledWith(
      expect.objectContaining({
        suffix: 'avatar',
        block: expect.objectContaining({ event: 'chat_avatar_changed', action: 'removed' }),
      }),
    );

    await handler.handle(
      makeEvent(CHAT_EVENTS.MESSAGE_PINNED, {
        conversationId: 'conv-1',
        messageId: 'm-pin',
        pinnedBy: 'u-actor',
      }),
    );
    expect(systemMessages.post).toHaveBeenLastCalledWith(
      expect.objectContaining({
        block: expect.objectContaining({
          event: 'chat_message_pinned',
          targetMessageId: 'm-pin',
          excerpt: 'Согласовали с ГИПом Анна',
        }),
      }),
    );
  });

  it('в самостоятельном канале без проекта пишет только переименование/фото, но не участников', async () => {
    const { handler, systemMessages } = setup({
      type: 'project_channel',
      permissions: {},
      projectId: null,
    });
    await handler.handle(
      makeEvent(CHAT_EVENTS.MEMBER_ADDED, {
        conversationId: 'conv-1',
        userIds: ['u2'],
        role: 'member',
      }),
    );
    expect(systemMessages.post).not.toHaveBeenCalled();

    await handler.handle(
      makeEvent(CHAT_EVENTS.CONVERSATION_UPDATED, {
        conversationId: 'conv-1',
        avatarChanged: true,
        avatarAction: 'set',
      }),
    );
    expect(systemMessages.post).toHaveBeenCalledWith(
      expect.objectContaining({
        block: expect.objectContaining({ event: 'chat_avatar_changed', action: 'set' }),
      }),
    );
  });

  it('игнорирует беседы сущностей (task, project_channel с проектом, direct)', async () => {
    for (const conv of [
      { type: 'task', permissions: {}, projectId: null },
      { type: 'project_channel', permissions: {}, projectId: 'proj-1' },
      { type: 'direct', permissions: {}, projectId: null },
    ]) {
      const { handler, systemMessages } = setup(conv);
      await handler.handle(
        makeEvent(CHAT_EVENTS.MEMBER_ADDED, {
          conversationId: 'conv-1',
          userIds: ['u2'],
          role: 'member',
        }),
      );
      expect(systemMessages.post).not.toHaveBeenCalled();
    }
  });

  it('не цитирует удалённое или бесследно уничтоженное сообщение при закреплении', async () => {
    const { handler, systemMessages, messages } = setup({
      type: 'group',
      permissions: {},
      projectId: null,
    });
    messages.findByIdInConversation.mockResolvedValueOnce({
      id: 'm-del',
      text: 'Секрет',
      textFormat: 'plain',
      deletedAt: new Date(),
      obliterated: false,
    });
    await handler.handle(
      makeEvent(CHAT_EVENTS.MESSAGE_PINNED, {
        conversationId: 'conv-1',
        messageId: 'm-del',
        pinnedBy: 'u-actor',
      }),
    );
    messages.findByIdInConversation.mockResolvedValueOnce({
      id: 'm-oblit',
      text: 'Секрет 2',
      textFormat: 'plain',
      deletedAt: null,
      obliterated: true,
    });
    await handler.handle(
      makeEvent(CHAT_EVENTS.MESSAGE_PINNED, {
        conversationId: 'conv-1',
        messageId: 'm-oblit',
        pinnedBy: 'u-actor',
      }),
    );
    expect(systemMessages.post).not.toHaveBeenCalled();
  });

  it('не пишет chat_members_added для начального состава новой группы (initial: true)', async () => {
    const { handler, systemMessages } = setup({ type: 'group', permissions: {}, projectId: null });
    await handler.handle(
      makeEvent(CHAT_EVENTS.MEMBER_ADDED, {
        conversationId: 'conv-1',
        userIds: ['u2', 'u3'],
        role: 'member',
        initial: true,
      }),
    );
    expect(systemMessages.post).not.toHaveBeenCalled();
  });
});
