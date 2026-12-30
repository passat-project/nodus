import { Injectable } from '@nestjs/common';
import { ui } from '@nodus/contracts';
import { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { MESSAGE_COLS, type MessageRow } from './message-row.js';

/**
 * Жизненный цикл сообщения после отправки: правка текста и удаление по
 * правилу следа (#163 — надгробие/бесследно, каскад якорей, авто-unpin,
 * «удаление сильнее заморозки» цитат). Все методы — только внутри
 * транзакции правки/удаления (tx обязателен). Выделен из MessagesRepository
 * (I5: файл агрегата перерос 500 строк).
 */
@Injectable()
export class MessagesLifecycleRepository {
  /** Правка текста (только автор, не надгробие — гарантирует сервис).
   *  При `notifyReaders === true` (#1624) дополнительно фиксирует `edit_notified_at`
   *  и `conversations.last_edit_notified_at`; при тихой правке старый `edit_notified_at`
   *  сохраняется (повторная тихая правка не сбрасывает прошлое уведомление). */
  async updateEditText(
    conversationId: string,
    messageId: string,
    authorId: string,
    text: string,
    mentionedUserIds: string[],
    /** Накопительное множество (#239): union(ever, новая версия). */
    everMentionedUserIds: string[],
    tx: TransactionClient,
    /** Новый формат текста (#720, ADR-0063); undefined — оставить прежний. */
    textFormat?: string,
    /** Осознанная правка с колокольчиком «Уведомить прочитавших» (#1624). */
    notifyReaders?: boolean,
  ): Promise<MessageRow> {
    const notify = notifyReaders === true;
    const rows = await tx.$queryRaw<MessageRow[]>(Prisma.sql`
      UPDATE messages
      SET text = ${text},
          text_format = COALESCE(${textFormat ?? null}::text, text_format),
          mentioned_user_ids = ${JSON.stringify(mentionedUserIds)}::jsonb,
          ever_mentioned_user_ids = ${JSON.stringify(everMentionedUserIds)}::jsonb,
          edited_at = now(),
          edit_notified_at = CASE WHEN ${notify} THEN now() ELSE edit_notified_at END,
          updated_at = now()
      WHERE id = ${messageId}::uuid AND conversation_id = ${conversationId}::uuid
        AND author_id = ${authorId}::uuid AND deleted_at IS NULL
      RETURNING ${MESSAGE_COLS}
    `);
    if (!rows[0]) throw new Error(`updateEditText: message ${messageId} not updatable`);
    // Фиксируем момент последней правки (и осознанной правки — #1624) в шапке
    // беседы, чтобы `UNREAD_BUCKETS_LATERAL` отсекал полностью прочитанные беседы.
    if (notify && rows[0].editNotifiedAt) {
      await tx.$executeRaw(Prisma.sql`
        UPDATE conversations
        SET last_edited_at = GREATEST(COALESCE(last_edited_at, '-infinity'::timestamptz), ${rows[0].editedAt}),
            last_edit_notified_at = GREATEST(COALESCE(last_edit_notified_at, '-infinity'::timestamptz), ${rows[0].editNotifiedAt})
        WHERE id = ${conversationId}::uuid
      `);
    } else {
      await tx.$executeRaw(Prisma.sql`
        UPDATE conversations
        SET last_edited_at = GREATEST(COALESCE(last_edited_at, '-infinity'::timestamptz), ${rows[0].editedAt})
        WHERE id = ${conversationId}::uuid
      `);
    }
    return rows[0];
  }

  /**
   * Удаление: строка остаётся всегда (непрерывность seq, ссылки тредов/цитат,
   * аудит). obliterated=true — «бесследно» (исключается из выдач);
   * false — надгробие (text/цитата затёрты, вложения/реакции скрывает маппер).
   */
  async tombstone(
    conversationId: string,
    messageId: string,
    obliterated: boolean,
    tx: TransactionClient,
  ): Promise<MessageRow> {
    const rows = await tx.$queryRaw<MessageRow[]>(Prisma.sql`
      UPDATE messages
      SET deleted_at = now(), text = '', reply_snapshot = NULL,
          obliterated = ${obliterated}, updated_at = now()
      WHERE id = ${messageId}::uuid AND conversation_id = ${conversationId}::uuid
        AND deleted_at IS NULL
      RETURNING ${MESSAGE_COLS}
    `);
    if (!rows[0]) throw new Error(`tombstone: message ${messageId} already deleted`);
    return rows[0];
  }

  /** Авто-unpin при удалении закреплённого (#2060): возвращает `true`, если закреп реально существовал. */
  async deletePinByMessage(messageId: string, tx: TransactionClient): Promise<boolean> {
    const rows = await tx.$queryRaw<{ messageId: string }[]>(Prisma.sql`
      DELETE FROM conversation_pins
      WHERE message_id = ${messageId}::uuid
      RETURNING message_id AS "messageId"
    `);
    return rows.length > 0;
  }

  /**
   * Живые ответы-якоря (правило следа #163): ответ по reply_to_id или пост
   * треда (для корня треда), не удалённые. Удалённое (в т.ч. надгробие и
   * obliterated — у обоих deleted_at выставлен) якорем не считается.
   */
  async hasLiveReplies(
    conversationId: string,
    messageId: string,
    tx: TransactionClient,
  ): Promise<boolean> {
    const rows = await tx.$queryRaw<{ exists: boolean }[]>(Prisma.sql`
      SELECT EXISTS (
        SELECT 1 FROM messages
        WHERE conversation_id = ${conversationId}::uuid
          AND deleted_at IS NULL
          AND (reply_to_id = ${messageId}::uuid
               OR (thread_root_id = ${messageId}::uuid AND id <> ${messageId}::uuid))
      ) AS exists
    `);
    return rows[0]?.exists === true;
  }

  /**
   * Каскад #163: надгробие-якорь, потерявшее последний живой ответ (условие
   * в том же UPDATE — атомарно, гонки двух параллельных удалений исключены),
   * уходит в бесследное. true — коллапс случился (нужно событие).
   */
  async obliterateTombstone(
    conversationId: string,
    messageId: string,
    tx: TransactionClient,
  ): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
      UPDATE messages
      SET obliterated = true, updated_at = now()
      WHERE id = ${messageId}::uuid AND conversation_id = ${conversationId}::uuid
        AND deleted_at IS NOT NULL AND NOT obliterated
        AND NOT EXISTS (
          SELECT 1 FROM messages r
          WHERE r.conversation_id = messages.conversation_id
            AND r.deleted_at IS NULL
            AND (r.reply_to_id = messages.id
                 OR (r.thread_root_id = messages.id AND r.id <> messages.id))
        )
      RETURNING id
    `);
    return rows.length > 0;
  }

  /** «Удаление сильнее заморозки»: цитаты-ответы → deleted=true. */
  async markRepliesDeleted(messageId: string, tx: TransactionClient): Promise<void> {
    await tx.$executeRaw(Prisma.sql`
      UPDATE messages
      SET reply_snapshot = jsonb_set(reply_snapshot, '{deleted}', 'true'::jsonb),
          updated_at = now()
      WHERE reply_to_id = ${messageId}::uuid AND reply_snapshot IS NOT NULL
    `);
  }

  /**
   * «Удаление сильнее заморозки» (#733): при удалении сообщения стирает его
   * сохранённый `excerpt` из системных строк `chat_message_pinned` этой беседы,
   * чтобы текст удалённого или модерированного сообщения не оставался в ленте.
   */
  async redactSystemPinExcerpts(
    conversationId: string,
    messageId: string,
    tx: TransactionClient,
  ): Promise<void> {
    await tx.$executeRaw(Prisma.sql`
      UPDATE messages
      SET payload = payload - 'excerpt',
          text = ${ui.chat.systemMessage.chat.messagePinned},
          updated_at = now()
      WHERE conversation_id = ${conversationId}::uuid
        AND kind = 'system'
        AND payload->>'event' = 'chat_message_pinned'
        AND payload->>'targetMessageId' = ${messageId}
    `);
  }
}
