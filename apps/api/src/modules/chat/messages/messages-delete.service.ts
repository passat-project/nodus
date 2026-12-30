import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { CHAT_EVENTS } from '@nodus/contracts';

import { EventBus } from '../../../core/events/event-bus.js';
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { AuditRepository } from '../../../core/audit/audit.repository.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { FILE_STORAGE, type FileStorage } from '../../../core/ports/file-storage.port.js';
import {
  FILE_TEXT_PURGER,
  type FileTextPurger,
} from '../../../core/ports/file-text-purger.port.js';
import { StorageUsageRegistry } from '../../../core/ports/storage-usage.registry.js';
import {
  ConversationsRepository,
  type MemberRow,
} from '../conversations/conversations.repository.js';
import {
  PROJECT_CHAT_READER,
  type ProjectChatReader,
} from '../../projects/ports/project-reader.port.js';
import { TASK_CHAT_READER, type TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import type { MessageRow } from './message-row.js';
import { AttachmentsRepository } from './attachments.repository.js';
import { MessagesRepository } from './messages.repository.js';
import { MessagesLifecycleRepository } from './messages-lifecycle.repository.js';
import { FavoritesRepository } from '../favorites/favorites.repository.js';
import { BacklinksWriteRepository } from '../backlinks/backlinks-write.repository.js';
import { VaultWriteRepository } from '../vault/vault-write.repository.js';
import { UnreadAnchorsRepository } from './unread-anchors.repository.js';
import { collapseAnchors } from './messages-delete-anchors.js';
import { canDeleteForeignMessage } from './messages-delete.policy.js';
import { assertProjectConversationAccess } from './project-conversation-access.helper.js';
import { assertTaskConversationAccess } from './task-conversation-access.helper.js';

/** Результат удаления: 204-семантика (бесследно) или надгробие.
 *  moderated — удалено ЧУЖОЕ сообщение по праву модерации (#245). */
export interface DeleteResult {
  message: MessageRow;
  obliterated: boolean;
  moderated: boolean;
  members: MemberRow[];
}

/**
 * Удаление сообщений — выделено из MessagesService (I5): транзакция правила
 * следа #163 (надгробие по живым ответам, каскад коллапса якорей и закладок)
 * разделяет инварианты агрегата, но не его код: отправка/правка/лента живут
 * в MessagesService. Чужое сообщение — только право модерации #245.
 */
@Injectable()
export class MessagesDeleteService {
  private readonly logger = new Logger(MessagesDeleteService.name);
  constructor(
    private readonly repo: MessagesRepository,
    private readonly lifecycle: MessagesLifecycleRepository,
    private readonly conversations: ConversationsRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly favoritesRepo: FavoritesRepository,
    private readonly vault: VaultWriteRepository,
    private readonly audit: AuditRepository,
    // #1264 (ADR-0050): очистка OCR-текста осиротевших вложений удалённого сообщения.
    @Optional() private readonly attachmentsRepo?: AttachmentsRepository,
    @Optional() @Inject(FILE_TEXT_PURGER) private readonly fileTextPurger?: FileTextPurger,
    // #1395: синхронное удаление рёбер `message_entity_mentions` в транзакции удаления.
    @Optional() private readonly backlinks?: BacklinksWriteRepository,
    // #1238 (F1): отправка осиротевших вложений удалённых сообщений в 30-дневную корзину.
    @Optional() @Inject(FILE_STORAGE) private readonly storage?: FileStorage,
    @Optional() private readonly usageRegistry?: StorageUsageRegistry,
    // #1714: синхронная проверка видимости задачи для бесед `type === 'task'` до транзакции.
    @Optional() @Inject(TASK_CHAT_READER) private readonly taskChat?: TaskChatReader,
    // #2038: синхронная проверка видимости проекта для проектных бесед до транзакции.
    @Optional() @Inject(PROJECT_CHAT_READER) private readonly projectChat?: ProjectChatReader,
    // #1845: каскадная очистка непросмотренных реакций при удалении сообщения.
    @Optional() private readonly unreadAnchors?: UnreadAnchorsRepository,
  ) {}

  /**
   * Удаление одного: правило следа «по ответам» (#163, вердикт владельца
   * 30.09) — след держат только ЖИВЫЕ ОТВЕТЫ (есть кому показывать цепочку);
   * прочтения ни при чём: ошибочное сообщение не оставляет мусор прочитавшим.
   * Оба варианта: авто-unpin, пометка цитат, событие, каскад коллапса якорей.
   * Бесследное (obliterated) исключается из всех выдач, но строка и seq
   * остаются (непрерывность ссылок/истории/аудита).
   * Чужое сообщение — только по праву модерации (#245): админ/владелец
   * беседы или глобальное право chat.moderate, только группы/каналы.
   */
  async delete(
    userId: string,
    conversationId: string,
    messageId: string,
    permissions: readonly string[] = [],
  ): Promise<DeleteResult> {
    // Строго ДО транзакции `deleteInternal`: синхронная проверка видимости задачи (#1714) и проекта (#2038).
    await assertTaskConversationAccess(this.conversations, this.taskChat, conversationId, {
      id: userId,
      permissions,
    });
    await assertProjectConversationAccess(this.conversations, this.projectChat, conversationId, {
      id: userId,
      permissions,
    });
    const { result, attachmentFileIds } = await this.deleteInternal(
      userId,
      conversationId,
      messageId,
      permissions,
    );
    // Аудит модерации (I7) пишется строго до best-effort очистки вложений (#1264).
    await this.auditModeratedDelete(userId, conversationId, result);
    await this.purgeOrphanAttachmentTexts(attachmentFileIds, userId);
    return result;
  }

  /** Пакетное удаление: недоступные (чужие без права модерации, чужой
   *  беседы, удалённые) пропускаются молча (мок). */
  async batchDelete(
    userId: string,
    conversationId: string,
    messageIds: string[],
    permissions: readonly string[] = [],
  ): Promise<{ removed: string[]; tombstones: { message: MessageRow; members: MemberRow[] }[] }> {
    // Строго ДО транзакций удаления: синхронная проверка видимости задачи (#1714) и проекта (#2038).
    await assertTaskConversationAccess(this.conversations, this.taskChat, conversationId, {
      id: userId,
      permissions,
    });
    await assertProjectConversationAccess(this.conversations, this.projectChat, conversationId, {
      id: userId,
      permissions,
    });
    const membership = await this.conversations.findMembership(conversationId, userId);
    if (!membership) throw DomainException.notFound('Conversation not found');
    const conversation = await this.conversations.findTypeAndPermissions(conversationId);
    const canForeign = conversation
      ? canDeleteForeignMessage({
          conversationType: conversation.type,
          memberRole: membership.role,
          permissions,
        })
      : false;
    const removed: string[] = [];
    const tombstones: { message: MessageRow; members: MemberRow[] }[] = [];
    const candidateFileIds: string[] = [];
    for (const messageId of messageIds) {
      const message = await this.repo.findByIdInConversation(conversationId, messageId);
      if (!message || message.deletedAt || message.kind === 'system') continue;
      if (message.authorId !== userId && !canForeign) continue;
      const { result, attachmentFileIds } = await this.deleteInternal(
        userId,
        conversationId,
        messageId,
        permissions,
      );
      candidateFileIds.push(...attachmentFileIds);
      await this.auditModeratedDelete(userId, conversationId, result);
      if (result.obliterated) removed.push(messageId);
      else
        tombstones.push({
          message: result.message,
          members: await this.conversations.listMembers([conversationId]),
        });
    }
    await this.purgeOrphanAttachmentTexts(candidateFileIds, userId);
    return { removed, tombstones };
  }

  private async deleteInternal(
    userId: string,
    conversationId: string,
    messageId: string,
    permissions: readonly string[] = [],
  ): Promise<{ result: DeleteResult; attachmentFileIds: string[] }> {
    return this.txRunner.run(async (tx) => {
      const membership = await this.conversations.findMembership(conversationId, userId, tx);
      if (!membership) throw DomainException.notFound('Conversation not found');
      const message = await this.repo.findByIdInConversation(conversationId, messageId, tx);
      if (!message || message.deletedAt) throw DomainException.notFound('Message not found');
      if (message.kind === 'system') {
        throw DomainException.forbidden('System messages cannot be deleted');
      }
      const attachmentRows =
        (this.fileTextPurger || this.storage?.trash) &&
        typeof this.repo.attachmentsFor === 'function'
          ? await this.repo.attachmentsFor([messageId], tx)
          : [];
      const attachmentFileIds = [...new Set(attachmentRows.map((a) => a.fileId))];
      // #245: своё — всегда; чужое — только право модерации (группы/каналы,
      // админ/владелец беседы или chat.moderate). Проверка в транзакции —
      // свежая роль, не из кэша запроса.
      let moderated = false;
      const conversation =
        typeof this.conversations.findTypeAndPermissions === 'function'
          ? await this.conversations.findTypeAndPermissions(conversationId, tx)
          : null;
      if (message.authorId !== userId) {
        const allowed =
          conversation !== null &&
          canDeleteForeignMessage({
            conversationType: conversation.type,
            memberRole: membership.role,
            permissions,
          });
        if (!allowed) throw DomainException.forbidden('Only author can modify this message');
        moderated = true;
      }
      const deletedTaskId =
        conversation?.type === 'task' ? (conversation.taskId ?? undefined) : undefined;
      // Правило следа #163: надгробие — только при живых ответах (якорь
      // цепочки), иначе бесследно. Решает сервер, прочтения не участвуют.
      // «Избранное» (#215): беседа с собой (direct, user_min=user_max=автор —
      // состав неизменяем, гонок нет) — личный чат, следов не нужно: свои
      // записи удаляются БЕССЛЕДНО всегда (надгробие в витрине — баг
      // приёмки); прочтения/ознакомления там выключены, якорь цепочки
      // показывать некому. Выродившаяся группа/канал (1 участник) под гвард
      // НЕ попадает — там правило #163 работает как раньше.
      const selfChat = await this.conversations.isNotesConversation(
        conversationId,
        message.authorId,
        tx,
      );
      const hasReplies = selfChat
        ? false
        : await this.lifecycle.hasLiveReplies(conversationId, messageId, tx);
      const obliterated = !hasReplies;
      const tombstone = await this.lifecycle.tombstone(conversationId, messageId, obliterated, tx);
      const wasPinned = (await this.lifecycle.deletePinByMessage(messageId, tx)) === true;
      if (typeof this.lifecycle.redactSystemPinExcerpts === 'function') {
        await this.lifecycle.redactSystemPinExcerpts(conversationId, messageId, tx);
      }
      await this.lifecycle.markRepliesDeleted(messageId, tx);
      // Витрина #211: сообщение уходит из выдач (надгробие/бесследно) — его
      // вложения и ссылки гаснут: чистка строк ссылок + Δ счётчиков (та же tx).
      await this.vault.applyMessageDeleted(tx, conversationId, messageId);
      if (this.backlinks) {
        await this.backlinks.applyDeleted(tx, conversationId, messageId, userId);
      }
      if (this.unreadAnchors) {
        await this.unreadAnchors.deleteByMessageIds([messageId], tx);
      }
      // Каскад закладок (#215): оригинал удалён — строки избранного гаснут у
      // ВСЕХ владельцев (карточка-призрак не висит в витрине надгробием),
      // каждому — событие в его user-комнату (как при ручном снятии звезды;
      // фронт рефечит список и гасит звёзды).
      const owners = await this.favoritesRepo.deleteByMessage(messageId, tx);
      for (const ownerId of owners) {
        await this.eventBus.emit(
          tx,
          CHAT_EVENTS.FAVORITE_REMOVED,
          { userId: ownerId, conversationId, messageId },
          { actorId: userId, aggregateType: 'message', aggregateId: messageId },
        );
      }
      await this.eventBus.emit(
        tx,
        CHAT_EVENTS.MESSAGE_DELETED,
        {
          conversationId,
          ...(deletedTaskId ? { taskId: deletedTaskId } : {}),
          messageId,
          obliterated,
          ...(wasPinned ? { wasPinned: true } : {}),
        },
        { actorId: userId, aggregateType: 'conversation', aggregateId: conversationId },
      );
      await collapseAnchors(userId, conversationId, tombstone, this.lifecycle, this.eventBus, tx);
      return {
        result: {
          message: tombstone,
          obliterated,
          moderated,
          members: await this.conversations.listMembers([conversationId], tx),
        },
        attachmentFileIds,
      };
    });
  }

  /**
   * Освобождает вложения, на которые после удаления сообщения больше не ссылается
   * ни одно живое сообщение чата и ни одна сущность других модулей (#1238 F1, #1264):
   * отправляет их в единую 30-дневную корзину (со стиранием OCR-кэша), а при
   * отсутствии `storage.trash` в юнит-тестах — fallback на `fileTextPurger`.
   */
  private async purgeOrphanAttachmentTexts(
    fileIds: readonly string[],
    deletedBy: string | null = null,
  ): Promise<void> {
    if (
      fileIds.length === 0 ||
      !this.attachmentsRepo ||
      typeof this.attachmentsRepo.findUnusedFileIds !== 'function'
    ) {
      return;
    }
    try {
      const orphanFileIds = await this.attachmentsRepo.findUnusedFileIds(fileIds);
      if (orphanFileIds.length === 0) return;

      if (this.storage?.trash) {
        // Must-be-fresh сверка по всем модулям: не трогаем файл, если на него
        // ссылается письмо, БЗ, стикер или аватар (#1238).
        const usages = this.usageRegistry
          ? await this.usageRegistry.inspectFileIds(orphanFileIds)
          : new Map();
        const safeToTrash = orphanFileIds.filter((id) => !usages.has(id));
        if (safeToTrash.length > 0) {
          await this.storage.trash(safeToTrash, { deletedBy, reason: 'chat_message_deleted' });
        }
        return;
      }
      if (this.fileTextPurger) {
        await this.fileTextPurger.purgeByFileIds(orphanFileIds);
      }
    } catch (error) {
      // Пост-коммит очистка best-effort: сбой не должен превращать уже выполненное удаление в 500 (#1264).
      this.logger.warn(
        `Не удалось освободить вложения удалённого сообщения (${fileIds.length}): ${String(error)}`,
      );
    }
  }

  /** #245 (I7): чужое удаление — детальная аудит-запись поверх route-аудита:
   *  кто удалил, чьё сообщение, след/бесследно. Пишется после коммита tx —
   *  запись аудита не может откатить удаление и наоборот не маскирует его. */
  private async auditModeratedDelete(
    actorId: string,
    conversationId: string,
    result: DeleteResult,
  ): Promise<void> {
    if (!result.moderated) return;
    await this.audit.append({
      actorId,
      action: 'chat.message_moderated_delete',
      entityType: 'message',
      entityId: result.message.id,
      details: {
        conversationId,
        authorId: result.message.authorId,
        obliterated: result.obliterated,
      },
    });
  }
}
