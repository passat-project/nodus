import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { CHAT_EVENTS, ErrorCode } from '@nodus/contracts';

import { AuditRepository } from '../../../core/audit/audit.repository.js';
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { FILE_STORAGE, type FileStorage } from '../../../core/ports/file-storage.port.js';
import { StorageUsageRegistry } from '../../../core/ports/storage-usage.registry.js';
import { AttachmentsRepository } from '../messages/attachments.repository.js';
import { ConversationsRepository } from './conversations.repository.js';
import {
  ConversationsWriteRepository,
  type ConversationDeletionSnapshot,
} from './conversations-write.repository.js';

/** Типы бесед, которые администратор портала может удалить полностью (#1688). */
const ADMIN_DELETABLE_TYPES = new Set(['direct', 'group', 'project_channel']);
/** Размер чанка при переводе файлов удалённой беседы в корзину (защита от лимита bind-параметров PG). */
const TRASH_CHUNK_SIZE = 200;
/** Размер чанка целей обратных ссылок в одном outbox-событии `chat.backlinks_changed`. */
const BACKLINK_EVENT_CHUNK = 100;

/**
 * Полное удаление беседы администратором портала (#1688, право `core.admin`).
 *
 * Разрешено для `direct` (кроме личных «Заметок»/«Избранного» с `user_min = user_max`),
 * `group` без `systemKey` и ручных `project_channel` без проекта и `systemKey`.
 * В транзакции под `lockConversation`: сбор снимка → сброс `ON DELETE RESTRICT`
 * самоссылок `messages` → `DELETE FROM conversations` → `chat.conversation_deleted`
 * и `chat.backlinks_changed` (с `memberIds` для доставки после каскада).
 *
 * Осиротевшие файлы уходят в корзину после коммита чанками по 200 ID (fail-closed)
 * с повторной проверкой ссылок внутри `beforeMutate` под `FOR UPDATE`.
 */
@Injectable()
export class ConversationDeleteService {
  private readonly logger = new Logger(ConversationDeleteService.name);

  constructor(
    private readonly repo: ConversationsRepository,
    private readonly writer: ConversationsWriteRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly audit: AuditRepository,
    @Optional() private readonly attachmentsRepo?: AttachmentsRepository,
    @Optional() @Inject(FILE_STORAGE) private readonly storage?: FileStorage,
    @Optional() private readonly usageRegistry?: StorageUsageRegistry,
  ) {}

  /** Полностью удаляет беседу, если администратор является её участником. */
  async deleteByAdmin(actorId: string, conversationId: string): Promise<void> {
    const snapshot = await this.txRunner.run<ConversationDeletionSnapshot>(async (tx) => {
      await this.writer.lockConversation(conversationId, tx);

      const membership = await this.repo.findMembership(conversationId, actorId, tx);
      if (!membership) throw DomainException.notFound('Conversation not found');

      const snap = await this.writer.collectDeletionSnapshot(conversationId, tx);
      if (!snap) throw DomainException.notFound('Conversation not found');

      this.assertDeletable(snap);

      const deleted = await this.writer.deleteConversationCascade(conversationId, tx);
      if (!deleted) throw DomainException.notFound('Conversation not found');

      await this.eventBus.emit(
        tx,
        CHAT_EVENTS.CONVERSATION_DELETED,
        { conversationId, type: snap.type, memberIds: snap.memberIds, actorId },
        { actorId, aggregateType: 'conversation', aggregateId: conversationId },
      );

      for (let i = 0; i < snap.backlinkTargets.length; i += BACKLINK_EVENT_CHUNK) {
        await this.eventBus.emit(
          tx,
          CHAT_EVENTS.BACKLINKS_CHANGED,
          {
            conversationId,
            memberIds: snap.memberIds,
            targets: snap.backlinkTargets.slice(i, i + BACKLINK_EVENT_CHUNK),
          },
          { actorId, aggregateType: 'conversation', aggregateId: conversationId },
        );
      }

      return snap;
    });

    await this.writeDetailedAudit(actorId, snapshot);
    if (snapshot.avatarFileId && this.storage?.trashAvatar) {
      try {
        await this.storage.trashAvatar(snapshot.avatarFileId, actorId);
      } catch (error) {
        const errName = error instanceof Error ? error.name : 'unknown';
        this.logger.warn(`Avatar trash skipped for conversation ${snapshot.id} (${errName})`);
      }
    }
    await this.trashOrphanFiles(snapshot.id, snapshot.fileIds, actorId);
  }

  /** Проверяет, что беседа не системная, не сущностная и не личные «Заметки». */
  private assertDeletable(snap: ConversationDeletionSnapshot): void {
    if (!ADMIN_DELETABLE_TYPES.has(snap.type)) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        `Conversation type ${snap.type} cannot be deleted`,
      );
    }
    if (snap.systemKey) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'System company conversation cannot be deleted',
      );
    }
    if (snap.type === 'project_channel' && snap.projectId !== null) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Project channel is managed by the project and cannot be deleted',
      );
    }
    if (
      snap.type === 'direct' &&
      (snap.memberIds.length <= 1 || (snap.userMin !== null && snap.userMin === snap.userMax))
    ) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Personal notes conversation cannot be deleted',
      );
    }
  }

  /** Метаданные удаления без текста/названия приватной переписки и с отдельным `action`. */
  private async writeDetailedAudit(
    actorId: string,
    snapshot: ConversationDeletionSnapshot,
  ): Promise<void> {
    try {
      await this.audit.append({
        actorId,
        action: 'chat.conversation_admin_delete_meta',
        entityType: 'conversation',
        entityId: snapshot.id,
        details: {
          type: snapshot.type,
          membersCount: snapshot.memberIds.length,
          filesCount: snapshot.fileIds.length,
        },
      });
    } catch (error) {
      const errName = error instanceof Error ? error.name : 'unknown';
      this.logger.warn(`Audit meta failed for deleted conversation ${snapshot.id} (${errName})`);
    }
  }

  /** Перемещает осиротевшие файлы в корзину чанками по 200 (fail-closed + `beforeMutate`). */
  private async trashOrphanFiles(
    conversationId: string,
    fileIds: readonly string[],
    deletedBy: string,
  ): Promise<void> {
    if (
      fileIds.length === 0 ||
      !this.storage?.trash ||
      !this.attachmentsRepo?.findUnusedFileIds ||
      !this.usageRegistry
    ) {
      return;
    }
    for (let i = 0; i < fileIds.length; i += TRASH_CHUNK_SIZE) {
      const chunk = fileIds.slice(i, i + TRASH_CHUNK_SIZE);
      try {
        const chatOrphans = await this.attachmentsRepo.findUnusedFileIds(chunk);
        if (chatOrphans.length === 0) continue;

        const usages = await this.usageRegistry.inspectFileIds(chatOrphans);
        const safeToTrash = chatOrphans.filter((id) => !usages.has(id));
        if (safeToTrash.length === 0) continue;

        await this.storage.trash(safeToTrash, {
          deletedBy,
          reason: 'chat_conversation_deleted',
          beforeMutate: async (tx, lockedIds) => {
            const freshOrphans = await this.attachmentsRepo!.findUnusedFileIds(lockedIds, tx);
            if (freshOrphans.length !== lockedIds.length) {
              throw new Error('chat_file_reattached');
            }
            const freshUsages = await this.usageRegistry!.inspectFileIds(lockedIds, tx);
            if (freshUsages.size > 0) {
              throw new Error('cross_module_file_reattached');
            }
          },
        });
      } catch (error) {
        const errName = error instanceof Error ? error.name : 'unknown';
        this.logger.warn(
          `Orphan file trash skipped for conversation ${conversationId} chunk=${i} (${errName})`,
        );
      }
    }
  }
}
