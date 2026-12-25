import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/**
 * Прочитанность беседы — два курсора участника (#102 раунд 2, #971, #1516):
 *
 * - КУРСОР БЕСЕДЫ `conversation_members.last_read_seq/last_read_at` — бейдж
 *   непрочитанного: двигают и квитанции ленты, и квитанции треда («увидел
 *   где угодно = просмотрено»).
 * - КУРСОР ЛЕНТЫ `last_feed_read_seq/last_feed_read_at` — квитанции
 *   «Просмотрено» сообщений ленты/постов канала: двигают ТОЛЬКО квитанции
 *   ленты (POST /read без `threadRootId`), чтение обсуждения его не трогает
 *   (иначе сотрудник, читавший тред, числился просмотревшим ленту, #971).
 *
 * Watermark треда — thread-participants.repository. Выделен из
 * MessagesRepository (I5).
 */
@Injectable()
export class MessagesReadStateRepository {
  /**
   * Эксклюзивная блокировка строки участия (`FOR UPDATE`, #1516): сериализует
   * `POST /read` с параллельными квитанциями того же пользователя и с исключением
   * участника (`removeMember`/`removeMembers`), исключая TOCTOU-сироты в `thread_reads`.
   */
  async lockMembership(
    conversationId: string,
    userId: string,
    tx: TransactionClient,
  ): Promise<boolean> {
    const rows = await tx.$queryRaw<{ user_id: string }[]>(Prisma.sql`
      SELECT user_id
      FROM conversation_members
      WHERE conversation_id = ${conversationId}::uuid AND user_id = ${userId}::uuid
      FOR UPDATE
    `);
    return rows.length > 0;
  }

  /**
   * Продвижение watermark прочтения: seq монотонно (GREATEST — stale-устройство
   * не откатит), время чтения обновляется и при догоне правок (строго для
   * сообщений в своей области и с `msg.seq <= upToSeq`, чтобы частичный
   * просмотр верха не засчитывал отредактированные сообщения ниже вьюпорта, #1516).
   * `feed` — квитанция из ленты: двигает и курсор ленты.
   * Возвращает факт изменения (любой из курсоров) и фактическое БД-время чтения.
   */
  async advanceReadCursor(
    conversationId: string,
    userId: string,
    upToSeq: bigint,
    tx: TransactionClient,
    { feed, threadRootId }: { feed: boolean; threadRootId?: string },
  ): Promise<{ advanced: boolean; lastReadAt: Date | null }> {
    // В пустой беседе (upToSeq <= 0) не пишем фиктивный last_read_at и не эмитим событие (#1516).
    if (upToSeq <= 0n) {
      return { advanced: false, lastReadAt: null };
    }
    const seq = upToSeq.toString();
    const scopeFilter = threadRootId
      ? Prisma.sql`AND msg.thread_root_id = ${threadRootId}::uuid`
      : Prisma.sql`AND msg.thread_root_id IS NULL`;
    const rows = await tx.$queryRaw<{ last_read_seq: bigint; last_read_at: Date }[]>(Prisma.sql`
      UPDATE conversation_members m
      SET last_read_seq = GREATEST(m.last_read_seq, ${seq}::bigint),
          last_read_at = now(),
          updated_at = now()
      WHERE m.conversation_id = ${conversationId}::uuid AND m.user_id = ${userId}::uuid
        AND (m.last_read_seq < ${seq}::bigint
             OR m.last_read_at IS NULL
             OR EXISTS (
               SELECT 1 FROM messages msg
               WHERE msg.conversation_id = ${conversationId}::uuid
                 ${scopeFilter}
                 AND msg.seq <= ${seq}::bigint
                 AND msg.author_id <> ${userId}::uuid
                 AND msg.deleted_at IS NULL
                 AND NOT msg.obliterated
                 AND (
                   (msg.edit_notified_at IS NOT NULL AND msg.edit_notified_at > m.last_read_at)
                   OR (msg.edited_at IS NOT NULL
                       AND msg.edited_at > m.last_read_at
                       AND msg.mentioned_user_ids IS NOT NULL
                       AND (msg.mentioned_user_ids @> to_jsonb(${userId}::text)
                            OR msg.mentioned_user_ids @> to_jsonb('all'::text)))
                 )
             ))
      RETURNING m.last_read_seq, m.last_read_at
    `);
    let feedAdvanced = false;
    let feedReadAt: Date | null = null;
    if (feed) {
      const feedRows = await tx.$queryRaw<
        { last_feed_read_seq: bigint; last_feed_read_at: Date }[]
      >(
        Prisma.sql`
          UPDATE conversation_members m
          SET last_feed_read_seq = GREATEST(m.last_feed_read_seq, ${seq}::bigint),
              last_feed_read_at = now(),
              updated_at = now()
          WHERE m.conversation_id = ${conversationId}::uuid AND m.user_id = ${userId}::uuid
            AND (m.last_feed_read_seq < ${seq}::bigint
                 OR m.last_feed_read_at IS NULL
                 OR EXISTS (
                   SELECT 1 FROM messages msg
                   WHERE msg.conversation_id = ${conversationId}::uuid
                     AND msg.thread_root_id IS NULL
                     AND msg.seq <= ${seq}::bigint
                     AND msg.author_id <> ${userId}::uuid
                     AND msg.deleted_at IS NULL
                     AND NOT msg.obliterated
                     AND (
                       (msg.edit_notified_at IS NOT NULL AND msg.edit_notified_at > m.last_feed_read_at)
                       OR (msg.edited_at IS NOT NULL
                           AND msg.edited_at > m.last_feed_read_at
                           AND msg.mentioned_user_ids IS NOT NULL
                           AND (msg.mentioned_user_ids @> to_jsonb(${userId}::text)
                                OR msg.mentioned_user_ids @> to_jsonb('all'::text)))
                     )
                 ))
          RETURNING m.last_feed_read_seq, m.last_feed_read_at
        `,
      );
      feedAdvanced = feedRows.length > 0;
      feedReadAt = feedRows[0]?.last_feed_read_at ?? null;
    }
    if (rows.length === 0) {
      return { advanced: feedAdvanced, lastReadAt: feedReadAt };
    }
    return { advanced: true, lastReadAt: feedReadAt ?? rows[0]?.last_read_at ?? null };
  }

  /**
   * Возвращает `author_id` последнего корневого сообщения беседы для адресной
   * доставки `chat.message_read` в `user:<author>` (#1880), когда читатель стал
   * ПЕРВЫМ чужим участником, прочитавшим это сообщение (после последней осознанной
   * правки `edit_notified_at`). Проверка `NOT EXISTS` исключает шторм в больших
   * чатах на 170+ участников, а `EXISTS (conversation_members)` гарантирует, что
   * исключённый автор не получает события беседы.
   */
  async findFirstReaderNotifyAuthorId(
    conversationId: string,
    readerId: string,
    upToSeq: bigint,
    readAt: Date,
    tx: TransactionClient,
  ): Promise<string | null> {
    if (upToSeq <= 0n) return null;
    const seq = upToSeq.toString();
    const rows = await tx.$queryRaw<{ author_id: string }[]>(Prisma.sql`
      WITH last_msg AS (
        SELECT m.author_id, m.seq, m.edit_notified_at, m.deleted_at, m.kind
        FROM messages m
        WHERE m.conversation_id = ${conversationId}::uuid
          AND m.thread_root_id IS NULL
          AND NOT m.obliterated
        ORDER BY m.seq DESC
        LIMIT 1
      )
      SELECT lm.author_id
      FROM last_msg lm
      WHERE lm.author_id <> ${readerId}::uuid
        AND lm.deleted_at IS NULL
        AND lm.kind NOT IN (
          'system',
          'task_transition',
          'letter_transition',
          'task_action',
          'task_press',
          'step_message'
        )
        AND lm.seq <= ${seq}::bigint
        AND (lm.edit_notified_at IS NULL OR ${readAt}::timestamptz >= lm.edit_notified_at)
        AND EXISTS (
          SELECT 1 FROM conversation_members cm
          WHERE cm.conversation_id = ${conversationId}::uuid
            AND cm.user_id = lm.author_id
        )
        AND NOT EXISTS (
          SELECT 1 FROM conversation_members other
          WHERE other.conversation_id = ${conversationId}::uuid
            AND other.user_id <> lm.author_id
            AND other.user_id <> ${readerId}::uuid
            AND other.last_feed_read_seq >= lm.seq
            AND other.last_feed_read_at IS NOT NULL
            AND (lm.edit_notified_at IS NULL OR other.last_feed_read_at >= lm.edit_notified_at)
        )
      LIMIT 1
    `);
    return rows[0]?.author_id ?? null;
  }
}
