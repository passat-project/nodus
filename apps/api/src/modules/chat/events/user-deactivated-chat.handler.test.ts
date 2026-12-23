import { describe, expect, it, vi } from 'vitest';
import { CHAT_EVENTS, DIRECTORY_EVENTS } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { UserDeactivatedChatHandler } from './user-deactivated-chat.handler.js';

/** Модульные тесты `UserDeactivatedChatHandler` (#1711): исключение уволенного сотрудника из бесед. */
describe('UserDeactivatedChatHandler (#1711)', () => {
  function makeDeps() {
    const tx = {} as TransactionClient;
    const conversations = {
      findMembership: vi.fn(),
      findTypeAndPermissions: vi.fn(),
    };
    const writes = {
      lockConversation: vi.fn(async () => undefined),
    };
    const memberships = {
      listNonDirectConversationIdsForUser: vi.fn(async () => [] as string[]),
      listNextOwnerCandidates: vi.fn(async () => [] as string[]),
      updateMemberRole: vi.fn(async () => true),
      removeMember: vi.fn(async () => true),
    };
    const txRunner = {
      run: vi.fn(async <T>(fn: (client: TransactionClient) => Promise<T>) => fn(tx)),
    };
    const eventBus = {
      emit: vi.fn(async () => undefined),
    };
    const userProfiles = {
      filterActiveUserIds: vi.fn(async (ids: readonly string[]) => [...ids]),
    };
    const handler = new UserDeactivatedChatHandler(
      conversations as never,
      writes as never,
      memberships as never,
      txRunner as never,
      eventBus as never,
      userProfiles as never,
    );
    return { handler, tx, conversations, writes, memberships, eventBus, userProfiles };
  }

  it('при увольнении (USER_DEACTIVATED) сохраняет членство, передаёт роль owner и понижает уволенного до member без системного сообщения', async () => {
    const { handler, tx, conversations, memberships, eventBus, userProfiles } = makeDeps();
    memberships.listNonDirectConversationIdsForUser.mockResolvedValue(['g-1']);
    conversations.findMembership.mockResolvedValue({ role: 'owner' });
    conversations.findTypeAndPermissions.mockResolvedValue({
      type: 'group',
      projectId: null,
      systemKey: null,
      permissions: null,
    });
    memberships.listNextOwnerCandidates.mockResolvedValue(['u-inactive', 'u-active']);
    userProfiles.filterActiveUserIds.mockResolvedValue(['u-active']);

    await handler.handle({
      id: 'ev-1',
      type: DIRECTORY_EVENTS.USER_DEACTIVATED,
      actorId: 'u-admin',
      aggregateType: 'user',
      aggregateId: 'u-fired',
      payload: { userId: 'u-fired' },
      createdAt: new Date().toISOString(),
    });

    expect(memberships.updateMemberRole).toHaveBeenCalledWith('g-1', 'u-active', 'owner', tx);
    expect(memberships.updateMemberRole).toHaveBeenCalledWith('g-1', 'u-fired', 'member', tx);
    expect(memberships.removeMember).not.toHaveBeenCalled();
    expect(eventBus.emit).toHaveBeenCalledTimes(2);
    expect(eventBus.emit).toHaveBeenCalledWith(
      tx,
      CHAT_EVENTS.MEMBER_ROLE_CHANGED,
      { conversationId: 'g-1', userId: 'u-active', role: 'owner', actorId: 'u-admin' },
      { actorId: 'u-admin', aggregateType: 'conversation', aggregateId: 'g-1' },
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      tx,
      CHAT_EVENTS.MEMBER_ROLE_CHANGED,
      {
        conversationId: 'g-1',
        userId: 'u-fired',
        role: 'member',
        actorId: 'u-admin',
        silent: true,
      },
      { actorId: 'u-admin', aggregateType: 'conversation', aggregateId: 'g-1' },
    );
  });

  it('при физическом удалении (USER_DELETED) исключает из не-личной беседы с передачей owner', async () => {
    const { handler, tx, conversations, memberships, eventBus, userProfiles } = makeDeps();
    memberships.listNonDirectConversationIdsForUser.mockResolvedValue(['g-1']);
    conversations.findMembership.mockResolvedValue({ role: 'owner' });
    conversations.findTypeAndPermissions.mockResolvedValue({
      type: 'group',
      projectId: null,
      systemKey: null,
      permissions: null,
    });
    memberships.listNextOwnerCandidates.mockResolvedValue(['u-active']);
    userProfiles.filterActiveUserIds.mockResolvedValue(['u-active']);

    await handler.handle({
      id: 'ev-1-del',
      type: DIRECTORY_EVENTS.USER_DELETED,
      actorId: 'u-admin',
      aggregateType: 'user',
      aggregateId: 'u-deleted',
      payload: { userId: 'u-deleted' },
      createdAt: new Date().toISOString(),
    });

    expect(memberships.updateMemberRole).toHaveBeenCalledWith('g-1', 'u-active', 'owner', tx);
    expect(memberships.removeMember).toHaveBeenCalledWith('g-1', 'u-deleted', tx);
    expect(eventBus.emit).toHaveBeenCalledWith(
      tx,
      CHAT_EVENTS.MEMBER_REMOVED,
      { conversationId: 'g-1', userId: 'u-deleted', actorId: 'u-admin' },
      { actorId: 'u-admin', aggregateType: 'conversation', aggregateId: 'g-1' },
    );
  });

  it('пропускает системные и direct-беседы и не промоутит owner в проектных чатах', async () => {
    const { handler, conversations, memberships, eventBus } = makeDeps();
    memberships.listNonDirectConversationIdsForUser.mockResolvedValue(['sys-1', 'proj-1']);
    conversations.findMembership.mockResolvedValue({ role: 'owner' });
    conversations.findTypeAndPermissions
      .mockResolvedValueOnce({
        type: 'group',
        projectId: null,
        systemKey: 'company_general',
        permissions: null,
      })
      .mockResolvedValueOnce({
        type: 'project_chat',
        projectId: 'p-1',
        systemKey: null,
        permissions: null,
      });

    await handler.handle({
      id: 'ev-2',
      type: DIRECTORY_EVENTS.USER_DELETED,
      actorId: 'u-admin',
      aggregateType: 'user',
      aggregateId: 'u-fired',
      payload: { userId: 'u-fired' },
      createdAt: new Date().toISOString(),
    });

    expect(memberships.updateMemberRole).not.toHaveBeenCalled();
    expect(memberships.removeMember).toHaveBeenCalledTimes(1);
    expect(memberships.removeMember).toHaveBeenCalledWith('proj-1', 'u-fired', expect.anything());
    expect(eventBus.emit).toHaveBeenCalledTimes(1);
  });

  it('игнорирует событие без валидного userId', async () => {
    const { handler, memberships } = makeDeps();
    await handler.handle({
      id: 'ev-3',
      type: DIRECTORY_EVENTS.USER_DEACTIVATED,
      actorId: 'u-admin',
      aggregateType: 'user',
      aggregateId: '',
      payload: {},
      createdAt: new Date().toISOString(),
    });
    expect(memberships.listNonDirectConversationIdsForUser).not.toHaveBeenCalled();
  });
});
