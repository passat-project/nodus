import type { ForwardMessagesBody } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { MessageActionsService } from './message-actions.service.js';

const ME = '11111111-1111-4111-8111-111111111111';
const PEER = '44444444-4444-4444-8444-444444444444';
const SOURCE = '22222222-2222-4222-8222-222222222222';
const TARGET = '33333333-3333-4333-8333-333333333333';
const ROOT = '55555555-5555-4555-8555-555555555555';
const TX = 'tx-handle';
const ACTOR = { id: ME, permissions: [] as string[] };

describe('MessageActionsService.forward — @упоминание в комментарии (#1677)', () => {
  it('ставит watermark по seq комментария (первой строки), а не последней копии', async () => {
    let nextSeq = 10n;
    const messages = {
      findByIdInConversation: vi.fn().mockResolvedValue({
        id: ROOT,
        authorId: 'other',
        threadRootId: null,
      }),
      findExistingByKeys: vi.fn(async () => []),
      findForwardSources: vi.fn().mockResolvedValue([
        {
          id: 'src-1',
          conversationId: SOURCE,
          authorId: 'other',
          threadRootId: null,
          kind: 'text',
          text: 'пересылаемое',
          textFormat: 'plain',
          deletedAt: null,
          obliterated: false,
        },
      ]),
      allocateSeqs: vi.fn(async () => [10n, 11n]),
      copyAttachments: vi.fn(),
      touchLastMessageAt: vi.fn(),
      countThreadReplies: vi.fn().mockResolvedValue(1),
      countAllThreadReplies: vi.fn().mockResolvedValue(1),
      attachmentsFor: vi.fn(async () => []),
      insertMessage: vi.fn().mockImplementation(async (draft: Record<string, unknown>) => ({
        ...draft,
        id: `m-${nextSeq}`,
        seq: nextSeq++,
        authorId: ME,
        threadRootId: ROOT,
        createdAt: new Date(),
      })),
    };
    const conversations = {
      findMembership: vi.fn().mockResolvedValue({ userId: ME, role: 'member' }),
      findTypeAndPermissions: vi.fn().mockResolvedValue({
        type: 'project_channel',
        projectId: 'proj-1',
        taskId: null,
        letterId: null,
        permissions: {},
      }),
      listMembers: vi.fn().mockResolvedValue([]),
      listMembersPage: vi.fn().mockResolvedValue([{ userId: PEER, role: 'member' }]),
      allocateSeqs: vi.fn().mockResolvedValue(10n),
      touchLastMessageAt: vi.fn(),
      clearSnoozedForUser: vi.fn(),
      revealHidden: vi.fn(),
    };
    const threadParticipants = { upsert: vi.fn() };
    const service = new MessageActionsService(
      messages as never,
      messages as never,
      conversations as never,
      conversations as never,
      { toDtos: vi.fn(async (rows: unknown[]) => rows), toFreshDto: vi.fn() } as never,
      { run: vi.fn((cb: (tx: string) => unknown) => cb(TX)) } as never,
      { emit: vi.fn() } as never,
      {
        filterActiveUserIds: vi.fn().mockResolvedValue([PEER]),
        findRefs: vi.fn().mockResolvedValue([]),
      } as never,
      threadParticipants as never,
      { applyForwardCopies: vi.fn() } as never,
      {
        canView: vi.fn().mockResolvedValue(true),
        canPost: vi.fn().mockResolvedValue(true),
      } as never,
      undefined,
      undefined,
      undefined,
      {
        knowledgeStates: vi.fn().mockResolvedValue(new Map([['proj-1', { visibility: 'open' }]])),
      } as never,
    );
    const body: ForwardMessagesBody = {
      sourceConversationId: SOURCE,
      messageIds: ['src-1'],
      threadRootId: ROOT,
      comment: `Смотри @[Коллега](user:${PEER})`,
    };
    await service.forward(ACTOR, TARGET, body, 'fwd-key-mention');
    // Комментарий — seq 10, пересылаемая копия — seq 11; watermark упомянутого = 9n (10 - 1).
    expect(threadParticipants.upsert).toHaveBeenCalledWith(ROOT, PEER, 'mentioned', TX, 9n);
  });
});
