import { describe, expect, it, vi } from 'vitest';
import { CHAT_EVENTS, ErrorCode } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { MessagePinsService } from './message-pins.service.js';

/** Модульные тесты `MessagePinsService` (#1711): права на закрепы и защита от гонки с удалением. */
describe('MessagePinsService (#1711)', () => {
  const ACTOR = { id: 'u-1', permissions: [] as string[] };
  const ADMIN_ONLY_PERMS = {
    changeInfo: 'admin',
    addMembers: 'admin',
    removeMembers: 'admin',
    post: 'admin',
    manageSettings: 'owner',
  };

  function makeDeps(
    opts: {
      role?: string;
      convType?: string;
      projectId?: string | null;
      permissions?: unknown;
      canPostProject?: boolean;
      message?: { id: string; kind: string; deletedAt: Date | null; obliterated: boolean } | null;
    } = {},
  ) {
    const tx = {} as TransactionClient;
    const messages = {
      findByIdInConversation: vi.fn(async () => opts.message ?? null),
      findByIdInConversationForUpdate: vi.fn(async () =>
        opts.message === undefined
          ? { id: 'm-1', kind: 'text', deletedAt: null, obliterated: false }
          : opts.message,
      ),
    };
    const pins = {
      listWithMessages: vi.fn(async () => []),
      pin: vi.fn(async () => true),
      findByMessage: vi.fn(async () => null),
      unpin: vi.fn(async () => true),
    };
    const conversations = {
      findMembership: vi.fn(async () => ({ role: opts.role ?? 'member' })),
      findTypeAndPermissions: vi.fn(async () => ({
        type: opts.convType ?? 'group',
        projectId: opts.projectId ?? null,
        permissions: opts.permissions ?? null,
      })),
      listMembers: vi.fn(async () => []),
    };
    const mapper = { toDtos: vi.fn(async () => []) };
    const txRunner = {
      run: vi.fn(async <T>(fn: (client: TransactionClient) => Promise<T>) => fn(tx)),
    };
    const eventBus = { emit: vi.fn(async () => undefined) };
    const userProfiles = {
      findRefs: vi.fn(async () => [{ id: 'u-1', displayName: 'Алиса', avatarUrl: null }]),
    };
    const projectChat = {
      canView: vi.fn(async () => true),
      canPost: vi.fn(async () => opts.canPostProject ?? false),
    };
    const service = new MessagePinsService(
      messages as never,
      pins as never,
      conversations as never,
      mapper as never,
      txRunner as never,
      eventBus as never,
      userProfiles as never,
      undefined,
      undefined,
      undefined,
      projectChat as never,
    );
    return { service, tx, messages, pins, eventBus, projectChat };
  }

  it('запрещает рядовому member закреплять и откреплять в read-only канале (403)', async () => {
    const { service, pins } = makeDeps({
      role: 'member',
      convType: 'project_channel',
      projectId: null,
      permissions: ADMIN_ONLY_PERMS,
    });
    await expect(service.pin(ACTOR, 'c-news', 'm-1')).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });
    await expect(service.unpin(ACTOR, 'c-news', 'm-1')).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });
    expect(pins.pin).not.toHaveBeenCalled();
    expect(pins.unpin).not.toHaveBeenCalled();
  });

  it('проверяет projectChat.canPost в проектном канале и блокирует сообщение FOR UPDATE при закреплении', async () => {
    const denied = makeDeps({
      role: 'member',
      convType: 'project_channel',
      projectId: 'p-1',
      canPostProject: false,
    });
    await expect(denied.service.pin(ACTOR, 'c-proj', 'm-1')).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });

    const allowed = makeDeps({
      role: 'member',
      convType: 'project_channel',
      projectId: 'p-1',
      canPostProject: true,
    });
    await allowed.service.pin(ACTOR, 'c-proj', 'm-1');
    expect(allowed.messages.findByIdInConversationForUpdate).toHaveBeenCalledWith(
      'c-proj',
      'm-1',
      allowed.tx,
    );
    expect(allowed.eventBus.emit).toHaveBeenCalledWith(
      allowed.tx,
      CHAT_EVENTS.MESSAGE_PINNED,
      { conversationId: 'c-proj', messageId: 'm-1', pinnedBy: 'u-1' },
      expect.anything(),
    );
  });

  it('отклоняет закрепление удалённого или obliterated сообщения (404)', async () => {
    const deleted = makeDeps({
      message: { id: 'm-del', kind: 'text', deletedAt: new Date(), obliterated: false },
    });
    await expect(deleted.service.pin(ACTOR, 'c-1', 'm-del')).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });

    const oblit = makeDeps({
      message: { id: 'm-ob', kind: 'text', deletedAt: null, obliterated: true },
    });
    await expect(oblit.service.pin(ACTOR, 'c-1', 'm-ob')).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
  });
});
