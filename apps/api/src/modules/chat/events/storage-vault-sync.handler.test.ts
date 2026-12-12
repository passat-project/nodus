import { describe, expect, it, vi } from 'vitest';
import { CHAT_EVENTS, FILE_EVENTS, type DomainEvent } from '@nodus/contracts';

import type { TransactionRunner } from '../../../core/database/transaction-runner.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { AttachmentsRepository } from '../messages/attachments.repository.js';
import {
  StorageChatSyncService,
  StorageFilePurgedChatHandler,
  StorageFileRestoredChatHandler,
  StorageFileTrashedChatHandler,
} from './storage-vault-sync.handler.js';

describe('StorageChatSyncService и обработчики жизненного цикла файлов (#1238)', () => {
  it('группирует затронутые файлы по беседам и публикует chat.attachments_purged', async () => {
    const attachmentsRepo = {
      findConversationsByFileIds: vi.fn().mockResolvedValue([
        { conversationId: 'conv-1', fileId: 'f1' },
        { conversationId: 'conv-1', fileId: 'f2' },
        { conversationId: 'conv-2', fileId: 'f3' },
      ]),
    } as unknown as AttachmentsRepository;
    const txRunner = {
      run: vi.fn((fn: (tx: unknown) => Promise<unknown>) => fn({ tx: true })),
    } as unknown as TransactionRunner;
    const eventBus = { emit: vi.fn().mockResolvedValue(undefined) } as unknown as EventBus;

    const sync = new StorageChatSyncService(attachmentsRepo, txRunner, eventBus);
    await sync.notifyAffectedConversations(['f1', 'f2', 'f3'], 'admin-1');

    expect(eventBus.emit).toHaveBeenCalledTimes(2);
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      CHAT_EVENTS.ATTACHMENTS_PURGED,
      { conversationId: 'conv-1', fileIds: ['f1', 'f2'] },
      { actorId: 'admin-1', aggregateType: 'conversation', aggregateId: 'conv-1' },
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      CHAT_EVENTS.ATTACHMENTS_PURGED,
      { conversationId: 'conv-2', fileIds: ['f3'] },
      { actorId: 'admin-1', aggregateType: 'conversation', aggregateId: 'conv-2' },
    );
  });

  it('пропускает пустой список fileIds или отсутствие привязок к беседам', async () => {
    const attachmentsRepo = {
      findConversationsByFileIds: vi.fn().mockResolvedValue([]),
    } as unknown as AttachmentsRepository;
    const txRunner = { run: vi.fn() } as unknown as TransactionRunner;
    const eventBus = { emit: vi.fn() } as unknown as EventBus;
    const sync = new StorageChatSyncService(attachmentsRepo, txRunner, eventBus);

    await sync.notifyAffectedConversations([], null);
    await sync.notifyAffectedConversations(['f-unlinked'], 'admin-1');
    expect(txRunner.run).not.toHaveBeenCalled();
  });

  it('подписчики trashed/restored/purged пробрасывают fileIds и actorId в sync-сервис', async () => {
    const sync = {
      notifyAffectedConversations: vi.fn().mockResolvedValue(undefined),
    } as unknown as StorageChatSyncService;

    await new StorageFileTrashedChatHandler(sync).handle({
      type: FILE_EVENTS.TRASHED,
      actorId: 'a1',
      payload: { fileIds: ['f1'] },
    } as DomainEvent<{ fileIds?: string[] }>);
    await new StorageFileRestoredChatHandler(sync).handle({
      type: FILE_EVENTS.RESTORED,
      actorId: 'a2',
      payload: { fileIds: ['f2'] },
    } as DomainEvent<{ fileIds?: string[] }>);
    await new StorageFilePurgedChatHandler(sync).handle({
      type: FILE_EVENTS.PURGED,
      actorId: null,
      payload: { fileIds: ['f3'] },
    } as DomainEvent<{ fileIds?: string[] }>);

    expect(sync.notifyAffectedConversations).toHaveBeenNthCalledWith(1, ['f1'], 'a1');
    expect(sync.notifyAffectedConversations).toHaveBeenNthCalledWith(2, ['f2'], 'a2');
    expect(sync.notifyAffectedConversations).toHaveBeenNthCalledWith(3, ['f3'], null);
  });
});
