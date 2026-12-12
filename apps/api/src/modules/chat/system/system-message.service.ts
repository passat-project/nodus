import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  CHAT_EVENTS,
  CHAT_SYSTEM_AUTHOR_ID,
  formatSystemBlockText,
  type SystemBlock,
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
    const block = sanitizeSystemBlock(input.block);
    const text = formatSystemBlockText(block, input.fallbackText ?? '').trim();
    if (!text) return false;
    const authorId = block.systemActor || !input.actorId ? CHAT_SYSTEM_AUTHOR_ID : input.actorId;
    const clientMessageId = input.suffix
      ? `sys:${input.eventId}:${input.suffix}`
      : `sys:${input.eventId}`;

    return this.txRunner.run((tx) =>
      this.writeInTx(tx, {
        conversationId: input.conversationId,
        authorId,
        clientMessageId,
        text,
        block,
        createdAt: input.createdAt ?? new Date(),
      }),
    );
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
    },
  ): Promise<boolean> {
    const conv = await this.conversations.findTypeAndPermissions(params.conversationId, tx);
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
