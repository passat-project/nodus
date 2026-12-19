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

/**
 * Полное удаление беседы администратором портала (#1688, право `core.admin`).
 *
 * Разрешено для `direct` (кроме личных «Заметок»/«Избранного» с единственным
 * участником), `group` без `systemKey` и ручных `project_channel` без проекта
 * и `systemKey`. Системные чаты компании и беседы сущностей (задачи, письма,
 * проекты, папки) защищены от случайного удаления.
 *
 * Очистка в транзакции: сбор снимка → сброс `ON DELETE RESTRICT` самоссылок
 * `messages` → `DELETE FROM conversations` (каскад БД) → outbox-события
 * `chat.conversation_deleted` и `chat.backlinks_changed`. Осиротевшие файлы
 * (аватар и вложения) уходят в 30-дневную корзину после коммита (best-effort)
 * с обязательной сверкой `StorageUsageRegistry`.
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
        {
          conversationId,
          type: snap.type,
          memberIds: snap.memberIds,
          actorId,
        },
        { actorId, aggregateType: 'conversation', aggregateId: conversationId },
      );

      if (snap.backlinkTargets.length > 0) {
        await this.eventBus.emit(
          tx,
          CHAT_EVENTS.BACKLINKS_CHANGED,
          {
            conversationId,
            targets: snap.backlinkTargets,
          },
          { actorId, aggregateType: 'conversation', aggregateId: conversationId },
        );
      }

      return snap;
    });

    await this.writeDetailedAudit(actorId, snapshot);
    await this.trashOrphanFiles(snapshot.fileIds, actorId);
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
    if (snap.type === 'direct' && snap.memberIds.length <= 1) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Personal notes conversation cannot be deleted',
      );
    }
  }

  /** Детальная запись аудита поверх route-аудита (без текста переписки). */
  private async writeDetailedAudit(
    actorId: string,
    snapshot: ConversationDeletionSnapshot,
  ): Promise<void> {
    try {
      await this.audit.append({
        actorId,
        action: 'chat.conversation_admin_delete',
        entityType: 'conversation',
        entityId: snapshot.id,
        details: {
          type: snapshot.type,
          title: snapshot.title,
          membersCount: snapshot.memberIds.length,
          filesCount: snapshot.fileIds.length,
        },
      });
    } catch (error) {
      this.logger.warn(
        `Не удалось записать детальный аудит удаления беседы ${snapshot.id}: ${String(error)}`,
      );
    }
  }

  /** Перемещает осиротевшие файлы беседы в 30-дневную корзину (best-effort после коммита). */
  private async trashOrphanFiles(fileIds: readonly string[], deletedBy: string): Promise<void> {
    if (fileIds.length === 0 || !this.storage?.trash) return;
    try {
      const chatOrphans = this.attachmentsRepo?.findUnusedFileIds
        ? await this.attachmentsRepo.findUnusedFileIds(fileIds)
        : [...fileIds];
      if (chatOrphans.length === 0) return;

      const usages = this.usageRegistry
        ? await this.usageRegistry.inspectFileIds(chatOrphans)
        : new Map();
      const safeToTrash = chatOrphans.filter((id) => !usages.has(id));
      if (safeToTrash.length > 0) {
        await this.storage.trash(safeToTrash, {
          deletedBy,
          reason: 'chat_conversation_deleted',
        });
      }
    } catch (error) {
      this.logger.warn(
        `Не удалось освободить файлы удалённой беседы (${fileIds.length}): ${String(error)}`,
      );
    }
  }
}
