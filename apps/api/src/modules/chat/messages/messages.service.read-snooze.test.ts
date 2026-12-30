import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CHAT_EVENTS } from '@nodus/contracts';

import { MessagesService } from './messages.service.js';

const CONV = 'conv-1';
const ME = 'me-1';
const TX = 'tx-handle';

/** Прочтение снимает «Посмотреть позже» и эмитит chat.user_state_changed (#1960). */
describe('MessagesService.readConversation: снятие snoozed (#1960)', () => {
  const repo = {
    findMembership: vi.fn(),
    findLastSeq: vi.fn(),
    advanceReadCursor: vi.fn(),
    unreadCountFor: vi.fn(),
    unreadBucketsFor: vi.fn(),
    clearSnoozedForUser: vi.fn(),
  };
  const threadParticipants = { advanceReadCursor: vi.fn() };
  const threadReads = { advance: vi.fn() };
  const txRunner = { run: vi.fn((cb: (tx: string) => unknown) => cb(TX)) };
  const eventBus = { emit: vi.fn() };
  let service: MessagesService;

  beforeEach(() => {
    vi.clearAllMocks();
    repo.findMembership.mockResolvedValue({ conversationId: CONV, userId: ME, role: 'member' });
    repo.findLastSeq.mockResolvedValue(10n);
    repo.advanceReadCursor.mockResolvedValue({ advanced: false, lastReadAt: null });
    repo.unreadCountFor.mockResolvedValue(0);
    repo.unreadBucketsFor.mockResolvedValue({ urgent: 0, important: 0, normal: 0, quiet: 0 });
    repo.clearSnoozedForUser.mockResolvedValue(true);
    service = new MessagesService(
      repo as never,
      repo as never,
      repo as never,
      repo as never,
      {} as never,
      repo as never,
      repo as never,
      {} as never,
      {} as never,
      txRunner as never,
      eventBus as never,
      {} as never,
      threadParticipants as never,
      threadReads as never,
      {} as never,
      {} as never,
      {} as never,
      { canPost: vi.fn(async () => true) } as never,
    );
  });

  it('реальное снятие snoozed при прочтении эмитит USER_STATE_CHANGED', async () => {
    await service.readConversation(ME, CONV, 4);

    expect(repo.clearSnoozedForUser).toHaveBeenCalledWith(CONV, ME, TX);
    expect(eventBus.emit).toHaveBeenCalledWith(
      TX,
      CHAT_EVENTS.USER_STATE_CHANGED,
      { userId: ME, conversationId: CONV },
      { actorId: ME, aggregateType: 'conversation', aggregateId: CONV },
    );
  });

  it('отметки не было → событие не эмитится', async () => {
    repo.clearSnoozedForUser.mockResolvedValueOnce(false);

    await service.readConversation(ME, CONV, 4);

    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('снятие snoozed происходит и до раннего выхода при пустой области (target=0)', async () => {
    repo.findLastSeq.mockResolvedValue(0n);

    const result = await service.readConversation(ME, CONV, 1);

    expect(result).toMatchObject({ upToSeq: 0, lastSeq: 0, unreadCount: 0 });
    expect(repo.clearSnoozedForUser).toHaveBeenCalledWith(CONV, ME, TX);
    expect(eventBus.emit).toHaveBeenCalledWith(
      TX,
      CHAT_EVENTS.USER_STATE_CHANGED,
      { userId: ME, conversationId: CONV },
      { actorId: ME, aggregateType: 'conversation', aggregateId: CONV },
    );
    expect(repo.advanceReadCursor).not.toHaveBeenCalled();
  });
});
