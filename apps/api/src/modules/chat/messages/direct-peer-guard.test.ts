import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { assertDirectPeerActive } from './direct-peer-guard.js';
import { MessageActionsService } from './message-actions.service.js';

/**
 * Юнит-тесты защиты от отправки и пересылки сообщений в личный чат (`direct`)
 * с уволенным сотрудником (#1686).
 */
describe('assertDirectPeerActive (#1686)', () => {
  const ME = 'me-1';
  const PEER = 'fired-peer';
  const CONV = 'conv-direct';

  it('для не-direct бесед проверку не выполняет', async () => {
    const listMembers = vi.fn();
    const filterActiveUserIds = vi.fn();
    await assertDirectPeerActive(
      { conversations: { listMembers } as never, userProfiles: { filterActiveUserIds } as never },
      CONV,
      'group',
      ME,
      undefined,
    );
    expect(listMembers).not.toHaveBeenCalled();
    expect(filterActiveUserIds).not.toHaveBeenCalled();
  });

  it('приоритетно использует findDeactivatedUserIds и не путает invited с deactivated', async () => {
    const listMembers = vi.fn(async () => [{ userId: ME }, { userId: PEER }]);
    const findDeactivatedUserIds = vi.fn(async () => [] as string[]);
    const filterActiveUserIds = vi.fn(async () => [] as string[]);
    await assertDirectPeerActive(
      {
        conversations: { listMembers } as never,
        userProfiles: { findDeactivatedUserIds, filterActiveUserIds } as never,
      },
      CONV,
      'direct',
      ME,
      undefined,
    );
    expect(findDeactivatedUserIds).toHaveBeenCalledWith([PEER], undefined);
    expect(filterActiveUserIds).not.toHaveBeenCalled();
  });

  it('уволенный собеседник → 409 CHAT_PEER_DEACTIVATED (через findDeactivatedUserIds)', async () => {
    const listMembers = vi.fn(async () => [{ userId: ME }, { userId: PEER }]);
    const findDeactivatedUserIds = vi.fn(async () => [PEER]);
    await expect(
      assertDirectPeerActive(
        {
          conversations: { listMembers } as never,
          userProfiles: { findDeactivatedUserIds } as never,
        },
        CONV,
        'direct',
        ME,
        undefined,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.CHAT_PEER_DEACTIVATED });
  });

  it('без findDeactivatedUserIds откатывается на filterActiveUserIds', async () => {
    const listMembers = vi.fn(async () => [{ userId: ME }, { userId: PEER }]);
    const filterActiveUserIds = vi.fn(async () => [] as string[]);
    await expect(
      assertDirectPeerActive(
        {
          conversations: { listMembers } as never,
          userProfiles: { filterActiveUserIds } as never,
        },
        CONV,
        'direct',
        ME,
        undefined,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.CHAT_PEER_DEACTIVATED });
  });
});

/** Интеграционная проверка провода `assertDirectPeerActive` в `MessageActionsService.forward` (#1686). */
describe('MessageActionsService.forward — запрет пересылки в direct с уволенным (#1686)', () => {
  it('пересылка в direct с уволенным сотрудником → 409 CHAT_PEER_DEACTIVATED', async () => {
    const ME = 'me-1';
    const TARGET = 'conv-target';
    const SOURCE = 'conv-source';
    const messages = {
      allocateSeqs: vi.fn(async () => [8n]),
      insertMessage: vi.fn(),
      findExistingByKeys: vi.fn(async () => []),
      findForwardSources: vi.fn(async () => [
        { id: 'src-1', text: 'текст', deletedAt: null, authorId: 'a-1', threadRootId: null },
      ]),
    };
    const conversations = {
      findMembership: vi.fn(async () => ({ role: 'owner' })),
      findTypeAndPermissions: vi.fn(async () => ({
        id: TARGET,
        type: 'direct',
        projectId: null,
        permissions: { post: 'member' },
      })),
      listMembers: vi.fn(async () => [{ userId: ME }, { userId: 'fired-peer' }]),
    };
    const eventBus = { emit: vi.fn() };
    const userProfiles = {
      findRefs: vi.fn(async () => []),
      filterActiveUserIds: vi.fn(async () => []),
    };
    const service = new MessageActionsService(
      messages as never,
      messages as never,
      conversations as never,
      conversations as never,
      { toDtos: vi.fn(), toFreshDto: vi.fn() } as never,
      { run: vi.fn((cb: (tx: string) => unknown) => cb('TX')) } as never,
      eventBus as never,
      userProfiles as never,
      { upsert: vi.fn() } as never,
      { applyForwardCopies: vi.fn(async () => {}) } as never,
      { canPost: vi.fn(async () => true) } as never,
      undefined,
      undefined,
      undefined,
      {
        knowledgeStates: vi
          .fn()
          .mockImplementation(
            async (ids: readonly string[]) =>
              new Map(ids.map((id) => [id, { visibility: 'open' as const }])),
          ),
      } as never,
    );

    await expect(
      service.forward(
        { id: ME, permissions: [] },
        TARGET,
        { sourceConversationId: SOURCE, messageIds: ['src-1'], comment: 'обход?' },
        'fwd-fired',
      ),
    ).rejects.toMatchObject({ code: ErrorCode.CHAT_PEER_DEACTIVATED });
    expect(messages.insertMessage).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();
  });
});
