// Область квитанции чтения (#1026): лента и тред — разные адресаты
// WS-события, поэтому проверка отделена от общего контракта сервиса.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CHAT_EVENTS, ErrorCode } from '@nodus/contracts';

import { MessagesService } from './messages.service.js';

const CONV = 'conv-1';
const ME = 'me-1';
const ROOT = 'root-1';
const TX = 'tx-handle';

describe('MessagesService.readConversation: область квитанции (#1026)', () => {
  const repo = {
    findByIdInConversation: vi.fn(),
    findMaxThreadSeq: vi.fn(),
    lockMembership: vi.fn(),
    advanceReadCursor: vi.fn(),
  };
  const conversations = {
    findMembership: vi.fn(),
    findLastSeq: vi.fn(),
    unreadCountFor: vi.fn(async () => 0),
    unreadBucketsFor: vi.fn(async () => ({ urgent: 0, important: 0, normal: 0, quiet: 0 })),
    clearSnoozedForUser: vi.fn(async () => false),
  };
  const threadParticipants = { advanceReadCursor: vi.fn() };
  const threadReads = { advance: vi.fn() };
  const txRunner = { run: vi.fn((cb: (tx: string) => unknown) => cb(TX)) };
  const eventBus = { emit: vi.fn() };
  let service: MessagesService;

  beforeEach(() => {
    vi.clearAllMocks();
    conversations.findMembership.mockResolvedValue({ userId: ME, role: 'member' });
    repo.lockMembership.mockResolvedValue(true);
    conversations.findLastSeq.mockResolvedValue(10n);
    repo.findByIdInConversation.mockResolvedValue({ id: ROOT, threadRootId: null });
    repo.findMaxThreadSeq.mockResolvedValue(10n);
    repo.advanceReadCursor.mockResolvedValue({ advanced: true, lastReadAt: null });
    threadReads.advance.mockResolvedValue({ advanced: true, lastReadAt: null });
    service = new MessagesService(
      repo as never,
      repo as never, // запись
      repo as never, // правка/удаление
      repo as never, // прочитанность
      {} as never, // вложения
      conversations as never,
      conversations as never, // участие
      conversations as never, // черновики
      {} as never, // mapper
      txRunner as never,
      eventBus as never,
      {} as never, // профили
      threadParticipants as never,
      threadReads as never,
      {} as never, // стикеры
      {} as never, // непрочитанные
      {} as never, // уведомления
      {} as never, // права на пост
    );
  });

  it('квитанция ленты несёт threadRootId=null — галки тредов не трогаются', async () => {
    const readAt = new Date('2026-09-25T10:00:00Z');
    repo.advanceReadCursor.mockResolvedValue({ advanced: true, lastReadAt: readAt });

    await service.readConversation(ME, CONV, 4);

    expect(eventBus.emit).toHaveBeenCalledWith(
      TX,
      CHAT_EVENTS.MESSAGE_READ,
      {
        conversationId: CONV,
        userId: ME,
        upToSeq: 4,
        threadRootId: null,
        readAt: readAt.toISOString(),
        unreadCount: 0,
        unread: { urgent: 0, important: 0, normal: 0, quiet: 0 },
        lastSeq: 10,
      },
      { actorId: ME, aggregateType: 'conversation', aggregateId: CONV },
    );
  });

  it('первое чужое прочтение последнего корневого сообщения передаёт notifyAuthorId, а тред — нет (#1880)', async () => {
    const AUTHOR = 'author-1';
    const readAt = new Date('2026-12-25T11:46:00Z');
    const findFirstReaderNotifyAuthorId = vi.fn().mockResolvedValue(AUTHOR);
    Object.assign(repo, { findFirstReaderNotifyAuthorId });
    repo.advanceReadCursor.mockResolvedValue({ advanced: true, lastReadAt: readAt });

    await service.readConversation(ME, CONV, 10);

    expect(findFirstReaderNotifyAuthorId).toHaveBeenCalledWith(CONV, ME, 10n, readAt, TX);
    expect(eventBus.emit).toHaveBeenCalledWith(
      TX,
      CHAT_EVENTS.MESSAGE_READ,
      expect.objectContaining({
        conversationId: CONV,
        userId: ME,
        upToSeq: 10,
        threadRootId: null,
        notifyAuthorId: AUTHOR,
      }),
      { actorId: ME, aggregateType: 'conversation', aggregateId: CONV },
    );

    vi.clearAllMocks();
    conversations.findMembership.mockResolvedValue({ userId: ME, role: 'member' });
    repo.lockMembership.mockResolvedValue(true);
    conversations.findLastSeq.mockResolvedValue(10n);
    repo.findByIdInConversation.mockResolvedValue({ id: ROOT, threadRootId: null });
    repo.findMaxThreadSeq.mockResolvedValue(10n);
    repo.advanceReadCursor.mockResolvedValue({ advanced: true, lastReadAt: readAt });
    threadReads.advance.mockResolvedValue({ advanced: true, lastReadAt: readAt });

    await service.readConversation(ME, CONV, 9, ROOT);
    expect(findFirstReaderNotifyAuthorId).not.toHaveBeenCalled();
    expect(eventBus.emit).toHaveBeenCalledWith(
      TX,
      CHAT_EVENTS.MESSAGE_READ,
      expect.not.objectContaining({ notifyAuthorId: expect.anything() }),
      { actorId: ME, aggregateType: 'conversation', aggregateId: CONV },
    );
    delete (repo as { findFirstReaderNotifyAuthorId?: unknown }).findFirstReaderNotifyAuthorId;
  });

  it('квитанция треда несёт threadRootId треда и не двигает курсор ленты', async () => {
    const readAt = new Date('2026-09-25T11:00:00Z');
    repo.advanceReadCursor.mockResolvedValue({ advanced: true, lastReadAt: readAt });

    await service.readConversation(ME, CONV, 9, ROOT);

    expect(repo.advanceReadCursor).toHaveBeenCalledWith(CONV, ME, 9n, TX, {
      feed: false,
      threadRootId: ROOT,
    });
    expect(threadReads.advance).toHaveBeenCalledWith(ROOT, ME, 9n, TX);
    expect(eventBus.emit).toHaveBeenCalledWith(
      TX,
      CHAT_EVENTS.MESSAGE_READ,
      {
        conversationId: CONV,
        userId: ME,
        upToSeq: 9,
        threadRootId: ROOT,
        readAt: readAt.toISOString(),
        unreadCount: 0,
        unread: { urgent: 0, important: 0, normal: 0, quiet: 0 },
        lastSeq: 10,
      },
      { actorId: ME, aggregateType: 'conversation', aggregateId: CONV },
    );
  });

  it('двинулся только watermark треда → событие всё равно уходит с БД-временем треда (#1026, #1516)', async () => {
    const threadReadAt = new Date('2026-09-25T12:00:00Z');
    repo.advanceReadCursor.mockResolvedValue({ advanced: false, lastReadAt: null });
    threadReads.advance.mockResolvedValue({ advanced: true, lastReadAt: threadReadAt });
    await service.readConversation(ME, CONV, 9, ROOT);

    expect(eventBus.emit).toHaveBeenCalledWith(
      TX,
      CHAT_EVENTS.MESSAGE_READ,
      {
        conversationId: CONV,
        userId: ME,
        upToSeq: 9,
        threadRootId: ROOT,
        readAt: threadReadAt.toISOString(),
        unreadCount: 0,
        unread: { urgent: 0, important: 0, normal: 0, quiet: 0 },
        lastSeq: 10,
      },
      { actorId: ME, aggregateType: 'conversation', aggregateId: CONV },
    );
  });

  it('тред не двинулся и беседа тоже → БЕЗ события', async () => {
    repo.advanceReadCursor.mockResolvedValue({ advanced: false, lastReadAt: null });
    threadReads.advance.mockResolvedValue({ advanced: false, lastReadAt: null });

    await service.readConversation(ME, CONV, 9, ROOT);

    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('квитанция треда клампится к MAX(seq) ответов треда; пустой тред/беседа не пишут курсор (#1516)', async () => {
    repo.findMaxThreadSeq.mockResolvedValue(6n);
    const readAt = new Date('2026-09-25T12:30:00Z');
    threadReads.advance.mockResolvedValue({ advanced: true, lastReadAt: readAt });

    const res = await service.readConversation(ME, CONV, 9, ROOT);
    expect(res.upToSeq).toBe(6);
    expect(threadReads.advance).toHaveBeenCalledWith(ROOT, ME, 6n, TX);

    // Пустой тред (0 ответов) → не двигаем курсоры и не эмитим событие.
    vi.clearAllMocks();
    conversations.findMembership.mockResolvedValue({ userId: ME, role: 'member' });
    repo.lockMembership.mockResolvedValue(true);
    conversations.findLastSeq.mockResolvedValue(10n);
    repo.findByIdInConversation.mockResolvedValue({ id: ROOT, threadRootId: null });
    repo.findMaxThreadSeq.mockResolvedValue(0n);

    const emptyRes = await service.readConversation(ME, CONV, 9, ROOT);
    expect(emptyRes.upToSeq).toBe(0);
    expect(repo.advanceReadCursor).not.toHaveBeenCalled();
    expect(threadReads.advance).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('threadRootId не корень беседы → NOT_FOUND (чужая беседа/ответ)', async () => {
    repo.findByIdInConversation.mockResolvedValue(null);

    await expect(service.readConversation(ME, CONV, 9, ROOT)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
    expect(repo.advanceReadCursor).not.toHaveBeenCalled();
  });

  it('блокирует строку conversation_members через FOR UPDATE и при исключении не пишет в thread_reads (#1516)', async () => {
    repo.lockMembership.mockResolvedValueOnce(false);

    await expect(service.readConversation(ME, CONV, 9, ROOT)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
    expect(repo.lockMembership).toHaveBeenCalledWith(CONV, ME, TX);
    expect(repo.advanceReadCursor).not.toHaveBeenCalled();
    expect(threadReads.advance).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();
  });
});
