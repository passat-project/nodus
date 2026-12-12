import { Injectable } from '@nestjs/common';
import {
  CHAT_EVENTS,
  FILE_EVENTS,
  type DomainEvent,
  type DomainEventHandler,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { AttachmentsRepository } from '../messages/attachments.repository.js';

interface FileLifecyclePayload {
  fileIds?: string[];
}

/**
 * Синхронизация открытых чатов при переносе файла в корзину, восстановлении
 * или физическом удалении из «Хранилища» (#1238): находит затронутые беседы
 * через `AttachmentsRepository` и публикует `chat.attachments_purged`, чтобы клиенты
 * мгновенно перерисовали ленту (заглушка `purged`), витрину и избранное без F5.
 */
@Injectable()
export class StorageChatSyncService {
  constructor(
    private readonly attachmentsRepo: AttachmentsRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
  ) {}

  async notifyAffectedConversations(
    fileIds: readonly string[],
    actorId: string | null,
  ): Promise<void> {
    if (fileIds.length === 0) return;
    const rows = await this.attachmentsRepo.findConversationsByFileIds(fileIds);
    if (rows.length === 0) return;

    const byConversation = new Map<string, string[]>();
    for (const r of rows) {
      const list = byConversation.get(r.conversationId) ?? [];
      list.push(r.fileId);
      byConversation.set(r.conversationId, list);
    }

    await this.txRunner.run(async (tx) => {
      for (const [conversationId, convFileIds] of byConversation) {
        await this.eventBus.emit(
          tx,
          CHAT_EVENTS.ATTACHMENTS_PURGED,
          { conversationId, fileIds: convFileIds },
          { actorId, aggregateType: 'conversation', aggregateId: conversationId },
        );
      }
    });
  }
}

/** Подписчик `file.trashed` → рассылка `chat.attachments_purged` в затронутые чаты. */
@Injectable()
export class StorageFileTrashedChatHandler implements DomainEventHandler<FileLifecyclePayload> {
  static readonly eventType = FILE_EVENTS.TRASHED;
  constructor(private readonly sync: StorageChatSyncService) {}
  handle(event: DomainEvent<FileLifecyclePayload>): Promise<void> {
    return this.sync.notifyAffectedConversations(
      event.payload?.fileIds ?? [],
      event.actorId ?? null,
    );
  }
}

/** Подписчик `file.restored` → оживление вложений в открытых чатах без F5. */
@Injectable()
export class StorageFileRestoredChatHandler implements DomainEventHandler<FileLifecyclePayload> {
  static readonly eventType = FILE_EVENTS.RESTORED;
  constructor(private readonly sync: StorageChatSyncService) {}
  handle(event: DomainEvent<FileLifecyclePayload>): Promise<void> {
    return this.sync.notifyAffectedConversations(
      event.payload?.fileIds ?? [],
      event.actorId ?? null,
    );
  }
}

/** Подписчик `file.purged` → фиксация окончательного удаления в открытых чатах. */
@Injectable()
export class StorageFilePurgedChatHandler implements DomainEventHandler<FileLifecyclePayload> {
  static readonly eventType = FILE_EVENTS.PURGED;
  constructor(private readonly sync: StorageChatSyncService) {}
  handle(event: DomainEvent<FileLifecyclePayload>): Promise<void> {
    return this.sync.notifyAffectedConversations(
      event.payload?.fileIds ?? [],
      event.actorId ?? null,
    );
  }
}

/** Провайдеры синхронизации чатов с модулем «Хранилище» (#1238). */
export const STORAGE_CHAT_PROVIDERS = [
  StorageChatSyncService,
  StorageFileTrashedChatHandler,
  StorageFileRestoredChatHandler,
  StorageFilePurgedChatHandler,
] as const;
