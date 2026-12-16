import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/**
 * Квитанции чтения тредов (#971, #1516): «Просмотрено» ответов обсуждения.
 * Пишется ЛЮБЫМ участником беседы, открывшим тред, — не только наблюдателям,
 * поэтому отделено от `thread_participants` (участие = уведомления). Watermark
 * трэда для точки «есть новые» живёт там же, где был (thread-participants).
 */
@Injectable()
export class ThreadReadsRepository {
  constructor(private readonly prisma: PrismaService) {}

  private client(tx?: TransactionClient): PrismaService | TransactionClient {
    return tx ?? this.prisma;
  }

  /**
   * GREATEST-watermark чтения треда + фактическое БД-время чтения (обновляется
   * и при догоне правок строго до `upToSeq`: частичный просмотр верха треда не
   * засчитывает отредактированные ответы ниже вьюпорта, #1516).
   * Возвращает факт движения и точное `last_read_at` из БД — для тихих повторов
   * и события без clock skew Node.js.
   */
  async advance(
    threadRootId: string,
    userId: string,
    upToSeq: bigint,
    tx?: TransactionClient,
  ): Promise<{ advanced: boolean; lastReadAt: Date | null }> {
    if (upToSeq <= 0n) {
      return { advanced: false, lastReadAt: null };
    }
    const client = this.client(tx);
    const seq = upToSeq.toString();
    const rows = await client.$queryRaw<{ last_read_seq: bigint; last_read_at: Date }[]>(Prisma.sql`
      INSERT INTO thread_reads (thread_root_id, user_id, last_read_seq, last_read_at)
      VALUES (${threadRootId}::uuid, ${userId}::uuid, ${seq}::bigint, now())
      ON CONFLICT (thread_root_id, user_id) DO UPDATE
      SET last_read_seq = GREATEST(thread_reads.last_read_seq, EXCLUDED.last_read_seq),
          last_read_at = now()
      WHERE thread_reads.last_read_seq < EXCLUDED.last_read_seq
         OR thread_reads.last_read_at IS NULL
         OR EXISTS (
           SELECT 1 FROM messages msg
           WHERE msg.thread_root_id = ${threadRootId}::uuid
             AND msg.seq <= ${seq}::bigint
             AND msg.author_id <> ${userId}::uuid
             AND msg.deleted_at IS NULL
             AND NOT msg.obliterated
             AND (
               (msg.edit_notified_at IS NOT NULL AND msg.edit_notified_at > thread_reads.last_read_at)
               OR (msg.edited_at IS NOT NULL
                   AND msg.edited_at > thread_reads.last_read_at
                   AND msg.mentioned_user_ids IS NOT NULL
                   AND (msg.mentioned_user_ids @> to_jsonb(${userId}::text)
                        OR msg.mentioned_user_ids @> to_jsonb('all'::text)))
             )
         )
      RETURNING thread_reads.last_read_seq, thread_reads.last_read_at
    `);
    return { advanced: rows.length > 0, lastReadAt: rows[0]?.last_read_at ?? null };
  }

  /** Курсоры чтения тредов для квитанций «Просмотрено»: батч по корням
   *  страницы сообщений, строго по ДЕЙСТВУЮЩИМ участникам беседы (исключённые
   *  участники не остаются в `readBy` ответов треда, #1516). */
  async readCursorsFor(
    threadRootIds: readonly string[],
  ): Promise<Map<string, { userId: string; lastReadSeq: bigint; lastReadAt: Date | null }[]>> {
    const byRoot = new Map<
      string,
      { userId: string; lastReadSeq: bigint; lastReadAt: Date | null }[]
    >();
    if (threadRootIds.length === 0) return byRoot;
    const rows = await this.prisma.$queryRaw<
      { threadRootId: string; userId: string; lastReadSeq: bigint; lastReadAt: Date | null }[]
    >(Prisma.sql`
      SELECT tr.thread_root_id AS "threadRootId", tr.user_id AS "userId",
             tr.last_read_seq AS "lastReadSeq", tr.last_read_at AS "lastReadAt"
      FROM thread_reads tr
      INNER JOIN messages root ON root.id = tr.thread_root_id
      INNER JOIN conversation_members cm
        ON cm.conversation_id = root.conversation_id AND cm.user_id = tr.user_id
      WHERE tr.thread_root_id = ANY(${threadRootIds}::uuid[])
    `);
    for (const row of rows) {
      const list = byRoot.get(row.threadRootId) ?? [];
      list.push({ userId: row.userId, lastReadSeq: row.lastReadSeq, lastReadAt: row.lastReadAt });
      byRoot.set(row.threadRootId, list);
    }
    return byRoot;
  }
}
