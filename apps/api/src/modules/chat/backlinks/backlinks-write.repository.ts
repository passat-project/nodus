import { randomUUID } from 'node:crypto';
import { Injectable, Optional } from '@nestjs/common';
import {
  CHAT_EVENTS,
  extractEntityMentions,
  type EntityMentionKind,
  type ExtractedEntityMention,
} from '@nodus/contracts';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import type { MessageRow } from '../messages/message-row.js';

/** Элемент пересылки для синхронной записи обратных ссылок (тот же формат, что у `VaultWriteRepository`). */
export interface ForwardedBacklinkCopy {
  message: MessageRow;
  text: string;
}

/** Объединяет и дедуплицирует цели `(entityKind, entityId)` для WS-события `chat.backlinks_changed`. */
function mergeTargets(
  lists: ReadonlyArray<ReadonlyArray<{ entityKind: EntityMentionKind; entityId: string }>>,
): Array<{ entityKind: EntityMentionKind; entityId: string }> {
  const seen = new Set<string>();
  const out: Array<{ entityKind: EntityMentionKind; entityId: string }> = [];
  for (const list of lists) {
    for (const item of list) {
      const key = `${item.entityKind}:${item.entityId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

/**
 * Писатель проекции `message_entity_mentions` (#1395, Р7):
 * вызывается строго ВНУТРИ транзакций `send`, `edit`, `deleteInternal` и `forward`
 * после записи строки `messages`. Сохраняет `created_at = message.createdAt` (чтобы
 * хронология и keyset-курсор не прыгали) и эмитит `chat.backlinks_changed` в ту же `tx`.
 */
@Injectable()
export class BacklinksWriteRepository {
  constructor(
    private readonly eventBus: EventBus,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  /** Запись упоминаний нового сообщения (вызывается при `pollDraft === null`). */
  async applySent(
    tx: TransactionClient,
    message: MessageRow,
    text: string,
    actorId: string,
  ): Promise<void> {
    const mentions = extractEntityMentions(text);
    if (mentions.length === 0) return;

    await this.insertMentions(tx, message, mentions);
    await this.emitChanged(tx, message.conversationId, mentions, actorId);
  }

  /** Пересчёт ручных (`source = 'manual'`) упоминаний при правке текста сообщения.
   *  Эмитит событие даже если набор ссылок не изменился, но текст обновился (живое обновление сниппета). */
  async applyEdited(
    tx: TransactionClient,
    message: MessageRow,
    nextText: string,
    actorId: string,
  ): Promise<void> {
    const previous = await tx.messageEntityMention.findMany({
      where: { messageId: message.id, source: 'manual' },
      select: { entityKind: true, entityId: true },
    });
    const oldTargets = previous.map((row) => ({
      entityKind: row.entityKind as EntityMentionKind,
      entityId: row.entityId,
    }));
    const nextTargets = extractEntityMentions(nextText);

    if (oldTargets.length > 0) {
      await tx.messageEntityMention.deleteMany({
        where: { messageId: message.id, source: 'manual' },
      });
    }
    if (nextTargets.length > 0) {
      await this.insertMentions(tx, message, nextTargets);
    }

    const union = mergeTargets([oldTargets, nextTargets]);
    if (union.length > 0) {
      await this.emitChanged(tx, message.conversationId, union, actorId);
    }
  }

  /** Удаление всех рёбер сообщения (и `manual`, и будущих `ai_suggested`) при soft/hard delete. */
  async applyDeleted(
    tx: TransactionClient,
    conversationId: string,
    messageId: string,
    actorId: string,
  ): Promise<void> {
    const existing = await tx.messageEntityMention.findMany({
      where: { messageId },
      select: { entityKind: true, entityId: true },
    });
    if (existing.length === 0) return;

    await tx.messageEntityMention.deleteMany({ where: { messageId } });
    const targets = mergeTargets([
      existing.map((row) => ({
        entityKind: row.entityKind as EntityMentionKind,
        entityId: row.entityId,
      })),
    ]);
    await this.emitChanged(tx, conversationId, targets, actorId);
  }

  /** Пакетная запись упоминаний при пересылке (включая сопроводительный комментарий и копии). */
  async applyForwardCopies(
    tx: TransactionClient,
    conversationId: string,
    copies: readonly ForwardedBacklinkCopy[],
    actorId: string,
  ): Promise<void> {
    if (copies.length === 0) return;
    const allLists: ExtractedEntityMention[][] = [];
    for (const copy of copies) {
      const mentions = extractEntityMentions(copy.text);
      if (mentions.length === 0) continue;
      await this.insertMentions(tx, copy.message, mentions);
      allLists.push(mentions);
    }
    const union = mergeTargets(allLists);
    if (union.length > 0) {
      await this.emitChanged(tx, conversationId, union, actorId);
    }
  }

  private async insertMentions(
    tx: TransactionClient,
    message: MessageRow,
    mentions: readonly ExtractedEntityMention[],
  ): Promise<void> {
    await tx.messageEntityMention.createMany({
      data: mentions.map((m) => ({
        id: randomUUID(),
        messageId: message.id,
        conversationId: message.conversationId,
        threadRootId: message.threadRootId,
        authorId: message.authorId,
        entityKind: m.entityKind,
        entityId: m.entityId,
        source: 'manual',
        createdAt: message.createdAt,
      })),
      skipDuplicates: true,
    });
  }

  /**
   * Идемпотентный исторический бэкфилл проекции `message_entity_mentions` (#1395):
   * проходит по всем живым сообщениям (кроме опросов) батчами и вставляет упоминания
   * с `skipDuplicates: true` и `createdAt = message.createdAt`.
   */
  async backfillAll(batchSize = 500): Promise<{ scanned: number; inserted: number }> {
    if (!this.prisma) {
      throw new Error('PrismaService is required for backlinks backfill');
    }
    let cursorId: string | undefined;
    let scanned = 0;
    let inserted = 0;

    for (;;) {
      const batch = await this.prisma.message.findMany({
        where: {
          deletedAt: null,
          obliterated: false,
          kind: { not: 'poll' },
        },
        select: {
          id: true,
          conversationId: true,
          threadRootId: true,
          authorId: true,
          text: true,
          createdAt: true,
        },
        orderBy: { id: 'asc' },
        take: batchSize,
        ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
      });
      if (batch.length === 0) break;

      scanned += batch.length;
      cursorId = batch[batch.length - 1]!.id;

      const rows = batch.flatMap((msg) =>
        extractEntityMentions(msg.text).map((m) => ({
          id: randomUUID(),
          messageId: msg.id,
          conversationId: msg.conversationId,
          threadRootId: msg.threadRootId,
          authorId: msg.authorId,
          entityKind: m.entityKind,
          entityId: m.entityId,
          source: 'manual',
          createdAt: msg.createdAt,
        })),
      );

      if (rows.length > 0) {
        const res = await this.prisma.messageEntityMention.createMany({
          data: rows,
          skipDuplicates: true,
        });
        inserted += res.count;
      }
    }

    return { scanned, inserted };
  }

  private async emitChanged(
    tx: TransactionClient,
    conversationId: string,
    targets: ReadonlyArray<{ entityKind: EntityMentionKind; entityId: string }>,
    actorId: string,
  ): Promise<void> {
    await this.eventBus.emit(
      tx,
      CHAT_EVENTS.BACKLINKS_CHANGED,
      { conversationId, targets: [...targets] },
      { actorId, aggregateType: 'conversation', aggregateId: conversationId },
    );
  }
}
