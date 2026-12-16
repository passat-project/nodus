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
}
