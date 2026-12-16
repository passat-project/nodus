import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  CHAT_EVENTS,
  CHAT_SYSTEM_AUTHOR_ID,
  formatSystemBlockText,
  systemBlockSchema,
  type SystemBlock,
  type SystemFileRef,
} from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { ConversationsRepository } from '../conversations/conversations.repository.js';
import { MessageDtoMapper } from '../messages/message-dto.mapper.js';
import { MessagesWriteRepository } from '../messages/messages-write.repository.js';
import { sanitizeSystemBlock } from './system-block-sanitize.helper.js';

/** Окно склейки файлов одной пачки загрузки в единую системную строку чата (10 мин, #495 Р4). */
const TASK_FILES_BATCH_WINDOW_MS = 10 * 60 * 1000;

/** Параметры пакетной записи системной строки прикрепления файла задачи (#495, Р4). */
export interface UpsertTaskFilesBatchInput {
  conversationId: string;
  taskId: string;
  eventId: string;
  actorId?: string | null;
  batchId?: string;
  file: Pick<SystemFileRef, 'fileId' | 'name' | 'mime' | 'size'>;
  createdAt?: Date;
}

/** Параметры записи системного сообщения `kind = 'system'` в беседу. */
export interface PostSystemMessageInput {
  /** Идентификатор целевой беседы (любого типа). */
  conversationId: string;
  /** Идентификатор исходного доменного события для идемпотентности `client_message_id`. */
  eventId: string;
  /** Необязательный суффикс ключа идемпотентности (если одно событие даёт >1 строки). */
  suffix?: string;
  /** Пользователь, совершивший действие; для системных событий (просрочка, авто-веха) — `null`. */
  actorId?: string | null;
  /** Структурированный payload системного блока. */
  block: SystemBlock;
  /** Резервный текст (используется для `legacy` или если форматтер вернул пустую строку). */
  fallbackText?: string;
  /** Метка времени записи (по умолчанию `new Date()`). */
  createdAt?: Date;
}

/**
 * Единый сервис записи системных сообщений (`kind = 'system'`, #733, #313)
 * для всех бесед портала (задачи, письма, общий чат проекта, чат папки,
 * групповые чаты и каналы без проекта).
 *
 * Гарантии:
 * - Идемпотентность по `(author_id, client_message_id = 'sys:<eventId>[:suffix]')`:
 *   повторная доставка outbox не создаёт дубликатов.
 * - Нулевой шум: НЕ обновляет `conversations.last_message_at`, НЕ раскрывает
 *   `hidden`, НЕ пишет в витрину (`vault`), НЕ инкрементирует счётчики непрочитанных
 *   (в т.ч. `unread_quiet`) и НЕ порождает уведомлений в колокольчике/Web Push.
 * - Живая доставка в открытую ленту: эмитит `chat.message_sent` с полным DTO,
 *   по которому клиенты вставляют строку локально без рефетча.
 */
@Injectable()
export class SystemMessageService {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly writes: MessagesWriteRepository,
    private readonly conversations: ConversationsRepository,
    private readonly mapper: MessageDtoMapper,
    private readonly eventBus: EventBus,
    private readonly featureFlags: FeatureFlagService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(SystemMessageService.name);
  }

  /** Записывает одну системную строку в беседу; тихо выходит при выключенном чате или дубле. */
  async post(input: PostSystemMessageInput): Promise<boolean> {
    if (!(await this.featureFlags.isEnabled('chat'))) return false;
    const prepared = this.prepareInput(input);
    if (!prepared) return false;
    return this.txRunner.run((tx) => this.writeInTx(tx, prepared));
  }

  /**
   * Записывает системную строку внутри уже открытой транзакции вызывающего
   * (для атомарности с изменением состава/сущности без риска потери при сбое, #1590).
   */
  async postInTx(tx: TransactionClient, input: PostSystemMessageInput): Promise<boolean> {
    const prepared = this.prepareInput(input);
    if (!prepared) return false;
    return this.writeInTx(tx, prepared);
  }

  private prepareInput(input: PostSystemMessageInput) {
    const block = sanitizeSystemBlock(input.block);
    const text = formatSystemBlockText(block, input.fallbackText ?? '').trim();
    if (!text) return null;
    const authorId = block.systemActor || !input.actorId ? CHAT_SYSTEM_AUTHOR_ID : input.actorId;
    const clientMessageId = input.suffix
      ? `sys:${input.eventId}:${input.suffix}`
      : `sys:${input.eventId}`;
    return {
      conversationId: input.conversationId,
      authorId,
      clientMessageId,
      text,
      block,
      createdAt: input.createdAt ?? new Date(),
    };
  }

  /**
   * Записывает или дописывает файл в тихую системную строку чата задачи (#495, Р4):
   * - при наличии `batchId` берёт `pg_advisory_xact_lock` ДО чтения и `allocateSeqs` (0 дыр `seq`);
   * - в окне 10 минут дописывает файл в существующую строку (дубль `fileId` → no-op `false`),
   *   эмитит `CHAT_EVENTS.MESSAGE_EDITED` с `silent: true` (0 уведомлений);
   * - иначе вставляет новую системную строку с полным DTO (уже гидрированным свежими URL).
   */
  async upsertTaskFilesBatch(input: UpsertTaskFilesBatchInput): Promise<boolean> {
    if (!(await this.featureFlags.isEnabled('chat'))) return false;
    const effectiveAuthor = input.actorId ?? CHAT_SYSTEM_AUTHOR_ID;
    const now = input.createdAt ?? new Date();
    const cleanFile: Pick<SystemFileRef, 'fileId' | 'name' | 'mime' | 'size'> = {
      fileId: input.file.fileId,
      name: input.file.name,
      ...(input.file.mime !== undefined ? { mime: input.file.mime } : {}),
      ...(input.file.size !== undefined ? { size: input.file.size } : {}),
    };

    return this.txRunner.run(async (tx) => {
      const conv = await this.conversations.findTypeAndPermissions(input.conversationId, tx);
      if (!conv) return false;

      let clientMessageId = `sys:${input.eventId}`;
      if (input.batchId) {
        await this.writes.lockTaskFilesBatch(input.conversationId, input.batchId, tx);
        const batchClientId = `sys:task-files:${input.taskId}:${input.batchId}`;
        const existing = await this.writes.findSystemMessageForUpdate(
          input.conversationId,
          effectiveAuthor,
          batchClientId,
          tx,
        );
        if (existing) {
          const parsed = systemBlockSchema.safeParse(existing.payload);
          const existingFiles = parsed.success ? (parsed.data.files ?? []) : [];
          const freshEnough =
            now.getTime() - existing.createdAt.getTime() <= TASK_FILES_BATCH_WINDOW_MS;
          if (
            parsed.success &&
            parsed.data.event === 'task_files_changed' &&
            freshEnough &&
            existingFiles.length < 20
          ) {
            if (existingFiles.some((f) => f.fileId === cleanFile.fileId)) {
              return false;
            }
            const nextBlock = sanitizeSystemBlock({
              ...parsed.data,
              files: [...existingFiles, cleanFile],
            });
            const nextText = formatSystemBlockText(nextBlock).trim();
            if (!nextText) return false;
            await this.writes.updateSystemMessagePayload(existing.id, nextText, nextBlock, tx);
            await this.eventBus.emit(
              tx,
              CHAT_EVENTS.MESSAGE_EDITED,
              {
                conversationId: input.conversationId,
                messageId: existing.id,
                authorId: effectiveAuthor,
                text: nextText,
                seq: Number(existing.seq),
                editedAt: now.toISOString(),
                silent: true,
                mentionedUserIds: [],
              },
              {
                actorId: effectiveAuthor === CHAT_SYSTEM_AUTHOR_ID ? null : effectiveAuthor,
                aggregateType: 'conversation',
                aggregateId: input.conversationId,
              },
            );
            return true;
          }
          // Старше 10 мин или достигнут предел 20 файлов → новая строка с уникальным eventId.
          clientMessageId = `sys:${input.eventId}`;
        } else {
          clientMessageId = batchClientId;
        }
      }

      const block = sanitizeSystemBlock({
        kind: 'system',
        event: 'task_files_changed',
        entity: 'task',
        action: 'added',
        files: [cleanFile],
      });
      const text = formatSystemBlockText(block).trim();
      if (!text) return false;

      return this.writeInTx(tx, {
        conversationId: input.conversationId,
        authorId: effectiveAuthor,
        clientMessageId,
        text,
        block,
        createdAt: now,
        conversationType: conv.type,
      });
    });
  }

  private async writeInTx(
    tx: TransactionClient,
    params: {
      conversationId: string;
      authorId: string;
      clientMessageId: string;
      text: string;
      block: SystemBlock;
      createdAt: Date;
      conversationType?: string;
    },
  ): Promise<boolean> {
    const conv = params.conversationType
      ? { type: params.conversationType }
      : await this.conversations.findTypeAndPermissions(params.conversationId, tx);
    if (!conv) return false;

    const seq = await this.writes.allocateSeqs(params.conversationId, 1, tx);
    const inserted = await this.writes.insertMessage(
      {
        id: randomUUID(),
        conversationId: params.conversationId,
        seq,
        authorId: params.authorId,
        clientMessageId: params.clientMessageId,
        text: params.text,
        kind: 'system',
        payload: params.block,
        replyToId: null,
        replySnapshot: null,
        threadRootId: null,
        fwd: null,
        urgent: false,
        mentionedUserIds: [],
        everMentionedUserIds: [],
        createdAt: params.createdAt,
      },
      tx,
    );
    if (!inserted) return false;

    const members = await this.conversations.listMembers([params.conversationId], tx);
    const message = await this.mapper.toFreshDto(inserted, {
      viewerId: params.authorId,
      members,
      replyOriginal: null,
      attachments: [],
      conversationType: conv.type,
      tx,
    });
    await this.eventBus.emit(
      tx,
      CHAT_EVENTS.MESSAGE_SENT,
      {
        conversationId: params.conversationId,
        messageId: inserted.id,
        seq: Number(inserted.seq),
        authorId: params.authorId,
        threadRootId: null,
        forwarded: false,
        urgent: false,
        mentionedUserIds: [],
        message,
      },
      {
        actorId: params.authorId === CHAT_SYSTEM_AUTHOR_ID ? null : params.authorId,
        aggregateType: 'conversation',
        aggregateId: params.conversationId,
      },
    );
    this.logger.debug(
      {
        conversationId: params.conversationId,
        event: params.block.event,
        seq: Number(inserted.seq),
      },
      'chat: системная строка записана',
    );
    return true;
  }
}
