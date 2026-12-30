import { describe, expect, it, vi } from 'vitest';

import { resolveChatPopupMasked } from './conversation-popup-mask.helper.js';
import { MessageActionsService } from './message-actions.service.js';

/**
 * Тесты согласованности маскирования живых десктоп-попапов с ADR-0064 (W15-12):
 * конфиденциальные беседы, задачи ограниченных типов и приватные встречи календаря.
 */
describe('resolveChatPopupMasked (W15-12)', () => {
  const CONV = '11111111-1111-4111-8111-111111111111';
  const TASK = '22222222-2222-4222-8222-222222222222';

  it('возвращает true для конфиденциальных бесед и непубличных задач (restricted)', async () => {
    expect(
      await resolveChatPopupMasked({
        conversations: {},
        conversationId: CONV,
        confidential: true,
      }),
    ).toBe(true);

    expect(
      await resolveChatPopupMasked({
        conversations: { findTaskId: vi.fn(async () => TASK) },
        taskChat: {
          confidentialTaskIds: vi.fn(async () => new Set<string>()),
          isPublicToProject: vi.fn(async () => false),
        },
        conversationId: CONV,
        conversationType: 'task',
      }),
    ).toBe(true);
  });

  it('маскирует чаты приватных встреч календаря и fail-closed при ошибке порта', async () => {
    const isPrivateConversation = vi.fn(async () => true);
    expect(
      await resolveChatPopupMasked({
        conversations: {
          findTypeAndPermissions: vi.fn(async () => ({
            id: CONV,
            type: 'group',
            title: null,
            systemKey: null,
            projectId: null,
            taskId: null,
            letterId: null,
            nodeId: null,
            entityClosed: false,
            permissions: {},
          })),
        },
        calendarPrivacy: { isPrivateConversation },
        conversationId: CONV,
      }),
    ).toBe(true);
    expect(isPrivateConversation).toHaveBeenCalledWith(CONV);

    expect(
      await resolveChatPopupMasked({
        conversations: {},
        calendarPrivacy: {
          isPrivateConversation: vi.fn(async () => {
            throw new Error('db down');
          }),
        },
        conversationId: CONV,
        conversationType: 'group',
      }),
    ).toBe(true);
  });

  it('не маскирует обычную открытую группу', async () => {
    expect(
      await resolveChatPopupMasked({
        conversations: {},
        calendarPrivacy: { isPrivateConversation: vi.fn(async () => false) },
        conversationId: CONV,
        conversationType: 'group',
      }),
    ).toBe(false);
  });

  it('MessageActionsService.forward внутри конфиденциальной беседы выставляет masked: true (W15-12)', async () => {
    const eventBus = { emit: vi.fn(async () => undefined) };
    const messages = {
      findForwardSources: vi.fn(async () => [
        {
          id: 'src-1',
          kind: 'text',
          text: 'секретный текст',
          textFormat: 'plain',
          deletedAt: null,
          authorId: 'u-1',
          threadRootId: null,
          conversationId: CONV,
        },
      ]),
      attachmentsFor: vi.fn(async () => []),
    };
    const writes = {
      findExistingByKeys: vi.fn(async () => []),
      allocateSeqs: vi.fn(async () => 10n),
      copyAttachments: vi.fn(async () => undefined),
      insertMessage: vi.fn(async (data: { id: string; seq: bigint; clientMessageId: string }) => ({
        ...data,
        conversationId: CONV,
        authorId: 'u-1',
        text: 'секретный текст',
        kind: 'text',
        threadRootId: null,
      })),
      touchLastMessageAt: vi.fn(async () => undefined),
    };
    const conversations = {
      findMembership: vi.fn(async () => ({ userId: 'u-1', role: 'member' })),
      findTypeAndPermissions: vi.fn(async () => ({
        type: 'letter',
        projectId: null,
        permissions: {},
      })),
      findLetterId: vi.fn(async () => 'letter-1'),
      findTaskId: vi.fn(async () => null),
      listMembers: vi.fn(async () => [{ userId: 'u-1', role: 'member' }]),
    };
    const service = new MessageActionsService(
      messages as never,
      writes as never,
      conversations as never,
      {
        revealHidden: vi.fn(async () => undefined),
        clearSnoozedForUser: vi.fn(async () => false),
      } as never,
      { toFreshDto: vi.fn(async (row: unknown) => row) } as never,
      { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn('TX')) } as never,
      eventBus as never,
      { findRefs: vi.fn(async () => []) } as never,
      { upsert: vi.fn(async () => undefined) } as never,
      { applyForwardCopies: vi.fn(async () => undefined) } as never,
      { canPost: vi.fn(async () => true) } as never,
      { textDeniedLetterIds: vi.fn(async () => new Set(['letter-1'])) } as never,
    );

    await service.forward(
      { id: 'u-1', permissions: [] },
      CONV,
      { sourceConversationId: CONV, messageIds: ['src-1'] },
      'fwd-same-conf',
    );

    expect(eventBus.emit).toHaveBeenCalledWith(
      'TX',
      'chat.message_sent',
      expect.objectContaining({ conversationId: CONV, masked: true }),
      expect.anything(),
    );
  });
});
