import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { MeetingChatProvider } from './meeting-chat.provider.js';

describe('MeetingChatProvider (#471)', () => {
  it('бросает NOT_FOUND при выключенном флаге chat', async () => {
    const provider = new MeetingChatProvider(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { isEnabled: vi.fn(async () => false) } as never,
    );
    await expect(
      provider.openOrCreateMeetingGroup({
        existingConversationId: null,
        actorId: randomUUID(),
        title: 'Встреча',
        memberIds: [],
        introText: 'Ссылка',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });

  it('создаёт групповой чат с обрезкой заголовка до 128 символов и шлёт первое сообщение', async () => {
    const convId = randomUUID();
    const actorId = randomUUID();
    const peerId = randomUUID();
    const conversations = {
      create: vi.fn(async () => ({ id: convId, type: 'group' })),
      patch: vi.fn(async () => ({ id: convId, type: 'group', title: 'А'.repeat(128) })),
    };
    const membersService = { add: vi.fn(async () => ({})) };
    const messages = { send: vi.fn(async () => ({})) };
    const claimSeriesConversation = vi.fn(async (id: string) => ({
      conversationId: id,
      claimed: true,
    }));
    const provider = new MeetingChatProvider(
      conversations as never,
      { findTypeAndPermissions: vi.fn(), findMembership: vi.fn() } as never,
      { deleteEmptyGroup: vi.fn(async () => undefined) } as never,
      {} as never,
      membersService as never,
      messages as never,
      {} as never,
      {} as never,
      { isEnabled: vi.fn(async () => true) } as never,
    );

    const res = await provider.openOrCreateMeetingGroup({
      existingConversationId: null,
      actorId,
      title: 'А'.repeat(200),
      memberIds: [actorId, peerId],
      introText: 'Вводное сообщение',
      claimSeriesConversation,
    });
    expect(conversations.create).toHaveBeenCalledWith(
      actorId,
      expect.objectContaining({ title: 'А'.repeat(128), memberIds: [] }),
    );
    expect(claimSeriesConversation).toHaveBeenCalledWith(convId);
    expect(membersService.add).toHaveBeenCalledWith(actorId, convId, { userIds: [peerId] });
    expect(messages.send).toHaveBeenCalledWith(
      { id: actorId, permissions: [] },
      convId,
      { text: 'Вводное сообщение' },
      expect.any(String),
    );
    expect(conversations.patch).toHaveBeenCalledWith(actorId, convId, { hidden: false });
    expect(res.id).toBe(convId);
  });

  it('для существующего чата добавляет недостающего инициатора и новых участников, затем раскрывает чат', async () => {
    const convId = randomUUID();
    const actorId = randomUUID();
    const peerId = randomUUID();
    const conversations = {
      patch: vi.fn(async () => ({ id: convId, type: 'group' })),
    };
    const conversationsRepo = {
      findTypeAndPermissions: vi.fn(async () => ({ type: 'group' })),
      findMembership: vi.fn(async () => null),
      listMembers: vi.fn(async () => [{ userId: peerId }]),
    };
    const conversationsWrites = { lockConversation: vi.fn(async () => undefined) };
    const membersRepo = { addMembers: vi.fn(async () => [actorId]) };
    const membersService = { add: vi.fn(async () => ({})) };
    const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
    const eventBus = { emit: vi.fn(async () => undefined) };

    const provider = new MeetingChatProvider(
      conversations as never,
      conversationsRepo as never,
      conversationsWrites as never,
      membersRepo as never,
      membersService as never,
      {} as never,
      txRunner as never,
      eventBus as never,
      { isEnabled: vi.fn(async () => true) } as never,
    );

    await provider.openOrCreateMeetingGroup({
      existingConversationId: convId,
      actorId,
      title: 'Встреча',
      memberIds: [actorId, peerId],
      introText: 'Не должно отправиться повторно',
    });
    expect(membersRepo.addMembers).toHaveBeenCalledWith(convId, [actorId], expect.anything());
    expect(membersService.add).toHaveBeenCalledWith(actorId, convId, { userIds: [peerId] });
    expect(conversations.patch).toHaveBeenCalledWith(actorId, convId, { hidden: false });
  });

  it('при allowAutoJoinActor=false отказывает (FORBIDDEN) в создании нового и входе в чужой чат серии', async () => {
    const convId = randomUUID();
    const guestId = randomUUID();
    const conversations = { create: vi.fn(), patch: vi.fn() };
    const conversationsRepo = {
      findTypeAndPermissions: vi.fn(async () => ({ type: 'group' })),
      findMembership: vi.fn(async () => null),
    };
    const provider = new MeetingChatProvider(
      conversations as never,
      conversationsRepo as never,
      {} as never,
      {} as never,
      { add: vi.fn() } as never,
      {} as never,
      {} as never,
      {} as never,
      { isEnabled: vi.fn(async () => true) } as never,
    );

    await expect(
      provider.openOrCreateMeetingGroup({
        existingConversationId: null,
        actorId: guestId,
        allowAutoJoinActor: false,
        title: 'Приватная серия',
        memberIds: [guestId],
        introText: 'Ссылка',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    expect(conversations.create).not.toHaveBeenCalled();

    await expect(
      provider.openOrCreateMeetingGroup({
        existingConversationId: convId,
        actorId: guestId,
        allowAutoJoinActor: false,
        title: 'Приватная серия',
        memberIds: [guestId],
        introText: 'Ссылка',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    expect(conversations.patch).not.toHaveBeenCalled();
  });
});
