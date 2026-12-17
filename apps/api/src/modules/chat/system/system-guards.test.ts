import { describe, expect, it, vi } from 'vitest';

import { isIndexableRawMessage, mapRawEpisodeMessage } from '../chat-episode-reader.helpers.js';
import { ChatEpisodeReaderProvider } from '../chat-episode-reader.provider.js';
import { FavoritesService } from '../favorites/favorites.service.js';
import { MessageActionsService } from '../messages/message-actions.service.js';
import { MessagePinsService } from '../messages/message-pins.service.js';
import { MessageReactionsService } from '../messages/message-reactions.service.js';
import { MessagesDeleteService } from '../messages/messages-delete.service.js';
import { loadValidatedThreadRoot } from '../messages/messages-send-guards.js';
import { loadReplyQuote } from '../messages/messages-send-prepare.js';
import { ThreadWatchService } from '../messages/thread-watch.service.js';
import { mapMessageRowToSearchDocuments } from '../search/message-search-source.helpers.js';

const systemRow = {
  id: 'm-sys',
  conversationId: 'c1',
  seq: 10n,
  authorId: 'u1',
  clientMessageId: 'sys:e1',
  text: 'Задача просрочена',
  kind: 'system',
  payload: null,
  urgent: false,
  mentionedUserIds: null,
  everMentionedUserIds: null,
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
  createdAt: new Date('2026-12-12T10:00:00Z'),
  updatedAt: new Date('2026-12-12T10:00:00Z'),
};

describe('Серверные гварды, уведомления и ИИ-поиск для kind=system (#733)', () => {
  const tx = {};
  const txRunner = { run: vi.fn((fn: (t: unknown) => Promise<unknown>) => fn(tx)) };
  const conversations = {
    findMembership: vi.fn().mockResolvedValue({ role: 'owner' }),
    findTypeAndPermissions: vi.fn().mockResolvedValue({ type: 'group', permissions: {} }),
  };

  it('запрещает удаление, закрепление, реакцию, ответ и пропускает избранное для kind=system', async () => {
    const messagesRepo = {
      findByIdInConversation: vi.fn().mockResolvedValue(systemRow),
      findByIds: vi.fn().mockResolvedValue([systemRow]),
      attachmentsFor: vi.fn().mockResolvedValue([]),
    };

    const deleteSvc = new MessagesDeleteService(
      messagesRepo as never,
      {} as never,
      conversations as never,
      txRunner as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(deleteSvc.delete('u1', 'c1', 'm-sys')).rejects.toThrow(
      'System messages cannot be deleted',
    );
    expect(await deleteSvc.batchDelete('u1', 'c1', ['m-sys'])).toEqual({
      removed: [],
      tombstones: [],
    });

    const pinsSvc = new MessagePinsService(
      messagesRepo as never,
      {} as never,
      conversations as never,
      {} as never,
      txRunner as never,
      {} as never,
      {} as never,
    );
    await expect(pinsSvc.pin('u1', 'c1', 'm-sys')).rejects.toThrow(
      'System messages cannot be pinned',
    );

    const reactSvc = new MessageReactionsService(
      messagesRepo as never,
      {} as never,
      conversations as never,
      txRunner as never,
      {} as never,
    );
    await expect(reactSvc.toggleReaction('u1', 'c1', 'm-sys', { emoji: '👍' })).rejects.toThrow(
      'System messages cannot have reactions',
    );

    await expect(
      loadReplyQuote(
        messagesRepo as never,
        'c1',
        { text: 'Ответ', replyToId: 'm-sys' } as never,
        tx as never,
      ),
    ).rejects.toThrow('Cannot reply to system messages');

    await expect(
      loadValidatedThreadRoot(messagesRepo as never, 'c1', 'm-sys', tx as never),
    ).rejects.toThrow('Cannot start a thread on system messages');

    const threadWatchSvc = new ThreadWatchService(
      messagesRepo as never,
      conversations as never,
      txRunner as never,
      {} as never,
    );
    await expect(threadWatchSvc.watchThread('u1', 'c1', 'm-sys')).rejects.toThrow(
      'Cannot watch a thread on system messages',
    );

    const favRepo = {
      findExisting: vi.fn().mockResolvedValue(new Set()),
      create: vi.fn(),
      findRow: vi.fn(),
    };
    const favSvc = new FavoritesService(
      favRepo as never,
      { toDtos: vi.fn().mockResolvedValue([]) } as never,
      messagesRepo as never,
      {} as never,
      conversations as never,
      {} as never,
      {} as never,
      txRunner as never,
      {} as never,
    );
    expect(await favSvc.add('u1', { messageIds: ['m-sys'] })).toEqual({ items: [] });
    expect(favRepo.create).not.toHaveBeenCalled();

    const fwdSvc = new MessageActionsService(
      { ...messagesRepo, findForwardSources: vi.fn().mockResolvedValue([systemRow]) } as never,
      { findExistingByKeys: vi.fn().mockResolvedValue([]) } as never,
      conversations as never,
      {} as never,
      {} as never,
      txRunner as never,
      {} as never,
      { findRefs: vi.fn().mockResolvedValue([]) } as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(
      fwdSvc.forward(
        { id: 'u1', permissions: [] },
        'c1',
        { sourceConversationId: 'c1', messageIds: ['m-sys'] },
        'idem-1',
      ),
    ).rejects.toThrow('System messages cannot be forwarded');

    await expect(
      fwdSvc.forward(
        { id: 'u1', permissions: [] },
        'c1',
        { sourceConversationId: 'c1', messageIds: ['m-live'], threadRootId: 'm-sys' },
        'idem-2',
      ),
    ).rejects.toThrow('Cannot start a thread on system messages');
  });

  it('исключает kind=system из векторных эпизодов ИИ и поисковой проекции', () => {
    const rawSystem = {
      ...systemRow,
      textFormat: 'plain',
      attachments: [],
    } as never;
    expect(isIndexableRawMessage(rawSystem)).toBe(false);
    expect(mapRawEpisodeMessage(rawSystem, new Map())).toBeNull();

    const docs = mapMessageRowToSearchDocuments(
      {
        ...systemRow,
        conversation: { type: 'group', letterId: null, taskId: null },
        attachments: [],
      },
      new Map(),
      {
        confidentialLetters: new Set(),
        deletedLetters: new Set(),
        confidentialTasks: new Set(),
        deletedTasks: new Set(),
        deniedFileIds: new Set(),
      },
    );
    expect(docs).toEqual([expect.objectContaining({ id: 'm-sys', deleted: true })]);
  });

  it('loadMainFeedBatch и loadMainMessagesByIds исключают kind=system в запросе и маппинге (#1654)', async () => {
    const rawSystem = { ...systemRow, textFormat: 'plain', attachments: [] };
    const rawText = {
      ...systemRow,
      id: 'm-txt',
      seq: 2n,
      kind: 'text',
      text: 'Отправили смету ГИПу',
      textFormat: 'plain',
      attachments: [],
    };
    const prisma = {
      conversation: {
        findUnique: vi.fn(async () => ({
          type: 'group',
          title: 'Отдел ГИП',
          taskId: null,
          letterId: null,
        })),
      },
      message: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce([rawSystem, rawText])
          .mockResolvedValueOnce([rawSystem, rawText]),
      },
    };
    const users = { findRefs: vi.fn(async () => [{ id: 'u1', displayName: 'Иванов Иван' }]) };
    const taskChat = {
      confidentialTaskIds: vi.fn(async () => new Set<string>()),
      deletedTaskIds: vi.fn(async () => new Set<string>()),
    };
    const letterChat = {
      textDeniedLetterIds: vi.fn(async () => new Set<string>()),
      deletedLetterIds: vi.fn(async () => new Set<string>()),
    };
    const provider = new ChatEpisodeReaderProvider(
      prisma as never,
      users as never,
      taskChat as never,
      letterChat as never,
    );

    const batch = await provider.loadMainFeedBatch('c1', null, 2);
    expect(batch.messages.map((m) => m.id)).toEqual(['m-txt']);
    expect(batch.nextAfterSeq).toBe(2);
    expect(prisma.message.findMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ where: expect.objectContaining({ kind: { not: 'system' } }) }),
    );

    const byIds = await provider.loadMainMessagesByIds('c1', ['m-sys', 'm-txt']);
    expect(byIds.map((m) => m.id)).toEqual(['m-txt']);
    expect(prisma.message.findMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ where: expect.objectContaining({ kind: { not: 'system' } }) }),
    );
  });
});
