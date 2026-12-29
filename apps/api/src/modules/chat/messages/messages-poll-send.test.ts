import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CHAT_EVENTS, ErrorCode, type SendMessageBody } from '@nodus/contracts';

import { DEFAULT_CONVERSATION_PERMISSIONS } from '../permissions.js';
import { MessagesService } from './messages.service.js';
import type { MemberRow } from '../conversations/conversations.repository.js';
import type { MessageRow } from './message-row.js';

const CONV = 'conv-1';
const ME = 'me-1';
const ACTOR = { id: ME, permissions: [] as string[] };
const TX = 'tx-handle';
const FRESH_DTO = { id: 'msg-new', sentinel: true } as never;

function makeMessage(overrides: Partial<MessageRow> = {}): MessageRow {
  const now = new Date('2026-09-24T09:00:00Z');
  return {
    id: 'msg-new',
    conversationId: CONV,
    seq: 7n,
    authorId: ME,
    clientMessageId: 'key-1',
    text: 'Текст',
    kind: 'text',
    payload: null,
    replyToId: null,
    replySnapshot: null,
    threadRootId: null,
    fwdConversationId: null,
    fwdMessageId: null,
    fwdAuthorId: null,
    fwdThreadRootId: null,
    editedAt: null,
    deletedAt: null,
    obliterated: false,
    urgent: false,
    mentionedUserIds: null,
    everMentionedUserIds: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeMember(overrides: Partial<MemberRow> = {}): MemberRow {
  return {
    conversationId: CONV,
    userId: ME,
    role: 'owner',
    lastReadSeq: 0n,
    lastReadAt: null,
    lastFeedReadSeq: 0n,
    lastFeedReadAt: null,
    joinedAt: new Date('2026-09-24T09:00:00Z'),
    pinned: false,
    muted: false,
    snoozed: false,
    hidden: false,
    ...overrides,
  };
}

function setup(withPolls = true, conversationType: 'group' | 'direct' = 'group') {
  const repo = {
    findExisting: vi.fn(async () => null),
    findByIdInConversation: vi.fn(async () => null),
    allocateSeqs: vi.fn(async () => 7n),
    insertMessage: vi.fn(async () => makeMessage()),
    claimAttachments: vi.fn(async () => []),
    touchLastMessageAt: vi.fn(async () => undefined),
    countUrgentSentSince: vi.fn(async () => 0),
  };
  const conversations = {
    findMembership: vi.fn(async () => makeMember()),
    findTypeAndPermissions: vi.fn(async () => ({
      id: CONV,
      type: conversationType,
      permissions: { ...DEFAULT_CONVERSATION_PERMISSIONS },
    })),
    listMembers: vi.fn(async () => []),
    clearDraft: vi.fn(async () => undefined),
    clearSnoozedForUser: vi.fn(async () => false),
    revealHidden: vi.fn(async () => undefined),
    countMembers: vi.fn(async () => 5),
  };
  const mapper = { toFreshDto: vi.fn(async () => FRESH_DTO), toDtos: vi.fn() };
  const polls = { createForMessage: vi.fn(async () => undefined) };
  const eventBus = {
    emit: vi.fn(async (...args: unknown[]) => {
      void args;
      return undefined;
    }),
  };
  const service = new MessagesService(
    repo as never,
    repo as never,
    repo as never,
    repo as never,
    { syncMessageAttachments: vi.fn(), renameMessageAttachments: vi.fn() } as never,
    conversations as never,
    conversations as never,
    conversations as never,
    mapper as never,
    { run: vi.fn((cb: (tx: string) => unknown) => cb(TX)) } as never,
    eventBus as never,
    { findRefs: vi.fn(async () => []) } as never,
    {
      upsert: vi.fn(),
      delete: vi.fn(),
      findLastRead: vi.fn(),
      advanceReadCursor: vi.fn(),
    } as never,
    { advance: vi.fn(), readCursorsFor: vi.fn() } as never,
    {
      findSticker: vi.fn(),
      findPackAccessible: vi.fn(),
      insertAttachmentForMessage: vi.fn(),
    } as never,
    { applyMessageSent: vi.fn(async () => undefined) } as never,
    { enqueue: vi.fn(async () => undefined) } as never,
    { canPost: vi.fn(async () => true) } as never,
    undefined,
    undefined,
    withPolls ? (polls as never) : undefined,
  );
  return { service, repo, conversations, polls, eventBus };
}

const pollBody: SendMessageBody = {
  text: '',
  poll: {
    question: 'Куда поедем?',
    options: ['Минск', 'Гомель'],
    multiple: false,
    anonymous: false,
    revote: true,
    allowAddOptions: false,
    closesAt: null,
  },
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('MessagesService: отправка опроса (#1121)', () => {
  it('kind=poll, payload-снапшот, текст-вопрос; вложения и черновик не трогаются', async () => {
    const { service, repo, conversations, polls, eventBus } = setup();
    await service.send(ACTOR, CONV, pollBody, 'poll-1');

    expect(repo.insertMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'poll',
        text: 'Куда поедем?',
        payload: expect.objectContaining({
          kind: 'poll',
          question: 'Куда поедем?',
          options: expect.arrayContaining([
            expect.objectContaining({ text: 'Минск' }),
            expect.objectContaining({ text: 'Гомель' }),
          ]),
        }),
      }),
      TX,
    );
    expect(polls.createForMessage).toHaveBeenCalledWith(
      TX,
      'msg-new',
      expect.objectContaining({ question: 'Куда поедем?', anonymous: false }),
      ME,
    );
    expect(repo.claimAttachments).not.toHaveBeenCalled();
    expect(conversations.clearDraft).not.toHaveBeenCalled();
    expect(repo.touchLastMessageAt).toHaveBeenCalledWith(CONV, TX);
    expect(eventBus.emit).toHaveBeenCalledWith(
      TX,
      CHAT_EVENTS.MESSAGE_SENT,
      expect.objectContaining({ messageId: 'msg-new', conversationId: CONV }),
      expect.anything(),
    );
    // Права и итоги опроса viewer-specific: в общий broadcast DTO не уходит,
    // клиенты рефечат событие под текущего зрителя (#1121).
    const payload = eventBus.emit.mock.calls[0]?.[2] as Record<string, unknown>;
    expect('message' in payload).toBe(false);
  });

  it('принудительно корневой и не важный даже при обходе схемы', async () => {
    const { service, repo } = setup();
    await service.send(
      ACTOR,
      CONV,
      {
        text: '',
        urgent: true,
        threadRootId: 'root-1',
        poll: pollBody.poll,
      } as SendMessageBody,
      'poll-2',
    );
    expect(repo.insertMessage).toHaveBeenCalledWith(
      expect.objectContaining({ threadRootId: null, urgent: false, kind: 'poll' }),
      TX,
    );
    expect(repo.findByIdInConversation).not.toHaveBeenCalled();
  });

  it('без PollsRepository — понятная ошибка, а не тихая отправка пустого опроса', async () => {
    const { service } = setup(false);
    await expect(service.send(ACTOR, CONV, pollBody, 'poll-3')).rejects.toThrow(
      'PollsRepository is not available',
    );
  });

  it('в личной переписке опрос отклоняется, сообщение не создаётся (#1793)', async () => {
    const { service, repo, polls } = setup(true, 'direct');
    await expect(service.send(ACTOR, CONV, pollBody, 'poll-direct')).rejects.toMatchObject({
      code: ErrorCode.CHAT_POLL_DIRECT_FORBIDDEN,
    });
    expect(repo.insertMessage).not.toHaveBeenCalled();
    expect(polls.createForMessage).not.toHaveBeenCalled();
  });
});
