/**
 * Применение состава вложений правки сообщения (#188; вынесено из
 * MessagesService — I5: транзакция отправки перевалила порог файла).
 * Содержимое — канон сервиса, вызывается только из edit().
 */

import { Logger } from '@nestjs/common';
import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  CHAT_EVENTS,
  ErrorCode,
  MENTION_ALL_ID,
  type EditMessageBody,
  type SendMessageBody,
} from '@nodus/contracts';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { FileStorage } from '../../../core/ports/file-storage.port.js';
import type { FileTextPurger } from '../../../core/ports/file-text-purger.port.js';
import type { StorageUsageRegistry } from '../../../core/ports/storage-usage.registry.js';
import type {
  StickersRepository,
  StickerAttachmentRow,
  StickerWithPackRow,
} from '../stickers/stickers.repository.js';
import type { VoiceTranscribeService } from '../voice/voice-transcribe.service.js';
import type { AttachmentsRepository } from './attachments.repository.js';
import type { ClaimedAttachmentRow, MessageRow } from './message-row.js';
import type { MessagesRepository } from './messages.repository.js';
import type { MessagesWriteRepository } from './messages-write.repository.js';
import { emitAttachmentsOcrRequested } from './messages-send-prepare.js';
import {
  attachmentKindDelta,
  emptyAttachmentDelta,
  type VaultAttachmentDelta,
} from '../vault/vault-kinds.js';

/** Зависимости edit (сокращённые Pick — тестируемость без всего сервиса). */
export interface EditAttachmentsDeps {
  repo: Pick<MessagesRepository, 'attachmentsFor'>;
  attachmentsRepo: Pick<
    AttachmentsRepository,
    'syncMessageAttachments' | 'renameMessageAttachments'
  >;
  eventBus?: Pick<EventBus, 'emit'>;
}

/** Применение состава вложений правки (#188): claim новых, detach
 *  убранных, reorder, переименования. Возвращает «была ли реальная смена»
 *  (сигнатура состава+имён до/после — решает editedAt и событие) и Δ
 *  счётчиков витрины по видам (#211: стикеры не правятся, в Δ не входят).
 *  Стикер-сообщение не правится ни составом, ни именами (стикер
 *  неделим, #143). Инвариант непустоты: текст или ≥1 вложение — иначе
 *  валидационная ошибка и откат транзакции (мусорный/чужой id в списке не
 *  оставит сообщение пустым — security-ревью #188). */
export async function syncEditAttachments(
  deps: EditAttachmentsDeps,
  messageId: string,
  userId: string,
  body: EditMessageBody,
  tx: TransactionClient,
): Promise<{ changed: boolean; delta: VaultAttachmentDelta; removedFileIds: string[] }> {
  // Стикер неделим (#143, #1916): запрещаем любую правку стикер-сообщения,
  // включая текстовую правку без `attachmentIds`/`attachmentRenames`.
  const before =
    typeof deps.repo.attachmentsFor === 'function'
      ? ((await deps.repo.attachmentsFor([messageId], tx)) ?? [])
      : [];
  if (before.some((a) => a.kind === 'sticker'))
    throw DomainException.forbidden('Sticker messages cannot be edited');
  if (body.attachmentIds === undefined && body.attachmentRenames === undefined)
    return { changed: false, delta: emptyAttachmentDelta(), removedFileIds: [] };
  if (body.attachmentIds !== undefined) {
    await deps.attachmentsRepo.syncMessageAttachments(messageId, body.attachmentIds, userId, tx);
  }
  if (body.attachmentRenames !== undefined && body.attachmentRenames.length > 0)
    await deps.attachmentsRepo.renameMessageAttachments(messageId, body.attachmentRenames, tx);
  const after = await deps.repo.attachmentsFor([messageId], tx);
  if (body.text.trim().length === 0 && after.length === 0) {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Message must have text or attachments');
  }
  const signature = (rows: typeof before) => rows.map((a) => `${a.id}:${a.name}`).join('|');
  const changed = signature(before) !== signature(after);
  if (deps.eventBus) {
    const prevIds = new Set(before.map((a) => a.id));
    const added = after.filter((a) => !prevIds.has(a.id));
    if (added.length > 0) {
      await emitAttachmentsOcrRequested(deps.eventBus, added, tx);
    }
  }
  const afterFileIds = new Set(after.map((a) => a.fileId));
  const removedFileIds = [
    ...new Set(before.map((a) => a.fileId).filter((fileId) => !afterFileIds.has(fileId))),
  ];
  return { changed, delta: attachmentKindDelta(before, after), removedFileIds };
}

const orphanPurgeLogger = new Logger('MessagesEditAttachments');

/**
 * Освобождает отвязанные при правке вложения, на которые больше не ссылается ни
 * одно живое сообщение чата и ни один другой модуль (#1238 F1, #1264): переносит
 * в 30-дневную корзину (со стиранием OCR-кэша) или fallback на `fileTextPurger`.
 */
export async function purgeOrphanAttachmentsAfterEdit(
  attachmentsRepo: Partial<Pick<AttachmentsRepository, 'findUnusedFileIds'>>,
  fileTextPurger: FileTextPurger | undefined,
  removedFileIds: readonly string[],
  opts?: {
    storage?: FileStorage;
    usageRegistry?: StorageUsageRegistry;
    actorId?: string | null;
  },
): Promise<void> {
  if (removedFileIds.length === 0 || typeof attachmentsRepo.findUnusedFileIds !== 'function') {
    return;
  }
  try {
    const orphanFileIds = await attachmentsRepo.findUnusedFileIds(removedFileIds);
    if (orphanFileIds.length === 0) return;

    if (opts?.storage?.trash) {
      const usages = opts.usageRegistry
        ? await opts.usageRegistry.inspectFileIds(orphanFileIds)
        : new Map();
      const safeToTrash = orphanFileIds.filter((id) => !usages.has(id));
      if (safeToTrash.length > 0) {
        await opts.storage.trash(safeToTrash, {
          deletedBy: opts.actorId ?? null,
          reason: 'attachment_detached',
        });
      }
      return;
    }
    if (fileTextPurger) {
      await fileTextPurger.purgeByFileIds(orphanFileIds);
    }
  } catch (error) {
    orphanPurgeLogger.warn(
      `Не удалось освободить отвязанные вложения (${removedFileIds.length}): ${String(error)}`,
    );
  }
}

/**
 * Привязывает вложения при отправке сообщения (стикер или claim трея), отмечает голосовые
 * на авто-транскрибацию и ставит PDF/DOCX/картинки в фоновый OCR в той же tx (I5, #1250).
 */
export async function attachSendFiles(
  deps: {
    stickersRepo: Pick<StickersRepository, 'insertAttachmentForMessage'>;
    writes: Pick<MessagesWriteRepository, 'claimAttachments'>;
    voiceTranscribe?: Pick<VoiceTranscribeService, 'markPendingForSend'>;
    eventBus: Pick<EventBus, 'emit'>;
  },
  input: {
    messageId: string;
    userId: string;
    body: SendMessageBody;
    isPoll: boolean;
    stickerHit: StickerWithPackRow | null;
    skipOcr: boolean;
  },
  tx: TransactionClient,
): Promise<(ClaimedAttachmentRow | StickerAttachmentRow)[]> {
  if (input.isPoll) return [];
  const claimed: (ClaimedAttachmentRow | StickerAttachmentRow)[] = input.stickerHit
    ? [
        await deps.stickersRepo.insertAttachmentForMessage(
          input.messageId,
          input.userId,
          input.stickerHit,
          input.stickerHit.pack,
          tx,
        ),
      ]
    : await deps.writes.claimAttachments(
        input.messageId,
        input.body.attachmentIds ?? [],
        input.userId,
        tx,
        input.body.attachmentRenames ?? [],
      );
  // В конфиденциальных беседах (`skipOcr === true`) не ставим голосовые в STT и вложения в OCR (ADR-0050, #1711).
  const attachments =
    deps.voiceTranscribe && input.stickerHit === null && !input.skipOcr
      ? await deps.voiceTranscribe.markPendingForSend(claimed as ClaimedAttachmentRow[], tx)
      : claimed;
  if (!input.skipOcr && input.stickerHit === null && attachments.length > 0) {
    await emitAttachmentsOcrRequested(deps.eventBus, attachments as ClaimedAttachmentRow[], tx);
  }
  return attachments;
}

/**
 * Публикует доменное событие `chat.message_sent` в транзакции отправки (вынесено из MessagesService, I5).
 */
export async function emitMessageSentEvent(
  eventBus: Pick<EventBus, 'emit'>,
  tx: TransactionClient,
  input: {
    conversationId: string;
    /** Тип беседы (#1624): нужен клиенту при холодном кэше для приоритета попапа. */
    conversationType?: string;
    /** ID задачи для бесед `type === 'task'` (#2028): живое обновление счётчика непрочитанных на `/tasks`. */
    taskId?: string | null;
    inserted: MessageRow;
    userId: string;
    threadRootId: string | null;
    urgent: boolean;
    mentionMatches: readonly string[];
    payloadMessage: unknown;
    /** Скрыть содержимое в системных попапах (конфиденциальная беседа / секретный проект, ADR-0064). */
    masked?: boolean;
  },
): Promise<void> {
  const {
    conversationId,
    conversationType,
    taskId,
    inserted,
    userId,
    threadRootId,
    urgent,
    mentionMatches,
    payloadMessage,
    masked,
  } = input;
  await eventBus.emit(
    tx,
    CHAT_EVENTS.MESSAGE_SENT,
    {
      conversationId,
      ...(conversationType ? { conversationType } : {}),
      ...(taskId ? { taskId } : {}),
      messageId: inserted.id,
      seq: Number(inserted.seq),
      authorId: userId,
      threadRootId,
      forwarded: false,
      urgent,
      mentionedUserIds: mentionMatches,
      ...(payloadMessage ? { message: payloadMessage } : {}),
      ...(masked ? { masked: true } : {}),
    },
    { actorId: userId, aggregateType: 'conversation', aggregateId: conversationId },
  );
}

/**
 * Публикует `chat.project_activity` в транзакции отправки (#456, Р7): адресное
 * событие для участников проекта, чтобы общая «Лента» и вкладка «Проекты»
 * обновлялись в реальном времени без утечки конфиденциальных сущностей.
 */
export async function emitProjectActivityEvent(
  eventBus: Pick<EventBus, 'emit'>,
  tx: TransactionClient,
  input: {
    projectId: string;
    conversationId: string;
    actorId: string;
    audience: readonly string[];
  },
): Promise<void> {
  if (input.audience.length === 0) return;
  await eventBus.emit(
    tx,
    CHAT_EVENTS.PROJECT_ACTIVITY,
    {
      projectId: input.projectId,
      conversationId: input.conversationId,
      audience: [...new Set(input.audience)],
    },
    { actorId: input.actorId, aggregateType: 'project', aggregateId: input.projectId },
  );
}

/**
 * Публикует доменное событие `chat.message_edited` в транзакции правки (#188, #239, #974):
 * несёт итоговый текст, якорь треда и дифф упоминаний для notifications.
 */
export async function emitMessageEditedEvent(
  eventBus: Pick<EventBus, 'emit'>,
  tx: TransactionClient,
  input: {
    conversationId: string;
    messageId: string;
    userId: string;
    updated: MessageRow;
    nextMentioned: readonly string[];
    previousEver: readonly string[];
    directNewMentioned: readonly string[];
    /** Осознанная правка с колокольчиком (#1624). */
    notifyReaders?: boolean;
  },
): Promise<void> {
  const {
    conversationId,
    messageId,
    userId,
    updated,
    nextMentioned,
    previousEver,
    directNewMentioned,
    notifyReaders,
  } = input;
  await eventBus.emit(
    tx,
    CHAT_EVENTS.MESSAGE_EDITED,
    {
      conversationId,
      messageId,
      editedAt: updated.editedAt!.toISOString(),
      authorId: userId,
      text: updated.text,
      textFormat: updated.textFormat === 'markdown' ? 'markdown' : 'plain',
      seq: Number(updated.seq),
      threadRootId: updated.threadRootId,
      mentionedUserIds: nextMentioned,
      previousMentionedUserIds: previousEver.filter((id) => id !== MENTION_ALL_ID),
      previousMentionedAll: previousEver.includes(MENTION_ALL_ID),
      directMentionedUserIds: directNewMentioned,
      ...(notifyReaders === true ? { notifyReaders: true } : {}),
    },
    { actorId: userId, aggregateType: 'conversation', aggregateId: conversationId },
  );
}

/**
 * Проверяет права на редактирование сообщения в беседе (#188, #380, #1072):
 * редактировать можно только живое текстовое сообщение и только его автору
 * (пересланную копию чужих слов править запрещено).
 */
export function assertMessageEditable(message: MessageRow | null, userId: string): MessageRow {
  if (!message || message.deletedAt) throw DomainException.notFound('Message not found');
  if (message.kind !== 'text') {
    throw DomainException.forbidden('Only text messages can be edited');
  }
  if (message.authorId !== userId) {
    throw DomainException.forbidden('Only author can modify this message');
  }
  if (message.fwdMessageId && message.fwdAuthorId !== userId) {
    throw DomainException.forbidden('Forwarded messages cannot be edited');
  }
  return message;
}
