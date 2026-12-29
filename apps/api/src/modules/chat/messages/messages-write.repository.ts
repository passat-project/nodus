import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import { safeFileName } from '../../../core/http/safe-file-name.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { MESSAGE_COLS, type ClaimedAttachmentRow, type MessageRow } from './message-row.js';

/**
 * Путь записи сообщений (отправка/пересылка): порядок (seq через лок строки
 * беседы), идемпотентная вставка (ON CONFLICT по автору+client_message_id —
 * crash-окно Redis-реплея закрывает БД), привязка/копии вложений, лимит
 * важных. Все записи сообщений идут ПОСЛЕ UPDATE conversations SET last_seq
 * (лок строки) → транзакции одной беседы сериализуются, порядок seq ==
 * порядку коммита. Выделен из MessagesRepository (I5: файл агрегата
 * перерос 500 строк; чтение/жизненный цикл/прочитанность — соседние файлы).
 */
@Injectable()
export class MessagesWriteRepository {
  constructor(private readonly prisma: PrismaService) {}

  private client(tx?: TransactionClient): PrismaService | TransactionClient {
    return tx ?? this.prisma;
  }

  /**
   * Выделяет `count` подряд идущих seq: инкремент last_seq с возвратом.
   * Лок строки беседы держится до конца транзакции — все вставки сообщений
   * беседы сериализуются (глобальный bigserial так не может: значение
   * выдаётся до коммита, конкурентные транзакции коммитятся вне порядка seq,
   * курсор «после N» теряет сообщения — см. комментарий модели Conversation).
   * Возвращает ПЕРВЫЙ seq диапазона (конец = first + count - 1).
   */
  async allocateSeqs(
    conversationId: string,
    count: number,
    tx: TransactionClient,
  ): Promise<bigint> {
    const rows = await tx.$queryRaw<{ last_seq: bigint }[]>(Prisma.sql`
      UPDATE conversations
      SET last_seq = last_seq + ${count}::bigint, updated_at = now()
      WHERE id = ${conversationId}::uuid
      RETURNING last_seq
    `);
    if (!rows[0]) throw new Error(`allocateSeqs: conversation ${conversationId} not found`);
    return rows[0].last_seq - BigInt(count) + 1n;
  }

  /** Активность беседы — только корневые сообщения (мок: тред не lastMessage). */
  async touchLastMessageAt(conversationId: string, tx: TransactionClient): Promise<void> {
    await tx.$executeRaw(Prisma.sql`
      UPDATE conversations
      SET last_message_at = GREATEST(last_message_at, now()), updated_at = now()
      WHERE id = ${conversationId}::uuid
    `);
  }

  /**
   * Идемпотентная вставка: ON CONFLICT (author_id, client_message_id)
   * DO NOTHING; пустой RETURNING = повтор (replay) → вызывающий делает
   * findExisting. Привязка вложений и побочные эффекты — на вызывающем.
   */
  async insertMessage(
    input: {
      id: string;
      conversationId: string;
      seq: bigint;
      authorId: string;
      clientMessageId: string;
      text: string;
      /** Формат текста сообщения (#720, ADR-0063): plain | markdown. */
      textFormat?: string;
      replyToId: string | null;
      replySnapshot: object | null;
      threadRootId: string | null;
      fwd: {
        conversationId: string;
        messageId: string;
        authorId: string;
        threadRootId: string | null;
      } | null;
      urgent: boolean;
      mentionedUserIds: string[];
      /** Накопительное множество (#239): ТОКЕНЫ без разворота «Все» —
       *  прямой тэг ≠ broadcast; на отправке = токенам текста. */
      everMentionedUserIds: string[];
      createdAt: Date;
      /** Вид сообщения (#380): обычная отправка — 'text'. */
      kind?: string;
      /** Данные блока (task_transition) — JSONB payload. */
      payload?: object | null;
    },
    tx: TransactionClient,
  ): Promise<MessageRow | null> {
    const snapshot = input.replySnapshot === null ? null : JSON.stringify(input.replySnapshot);
    const mentioned = JSON.stringify(input.mentionedUserIds);
    // ever = ТОКЕНЫ текста (#239): личный тэг и сентинел «Все», без
    // разворота — broadcast не глушит будущий первый личный тэг.
    const ever = JSON.stringify(input.everMentionedUserIds);
    const payload =
      input.payload === undefined || input.payload === null ? null : JSON.stringify(input.payload);
    const rows = await tx.$queryRaw<MessageRow[]>(Prisma.sql`
      INSERT INTO messages (
        id, conversation_id, seq, author_id, client_message_id, text, text_format,
        kind, payload,
        reply_to_id, reply_snapshot, thread_root_id,
        fwd_conversation_id, fwd_message_id, fwd_author_id, fwd_thread_root_id,
        urgent, mentioned_user_ids, ever_mentioned_user_ids,
        created_at, updated_at
      ) VALUES (
        ${input.id}::uuid, ${input.conversationId}::uuid, ${input.seq}::bigint,
        ${input.authorId}::uuid, ${input.clientMessageId}, ${input.text}, ${input.textFormat ?? 'plain'},
        ${input.kind ?? 'text'}, ${payload}::jsonb,
        ${input.replyToId}::uuid, ${snapshot}::jsonb, ${input.threadRootId}::uuid,
        ${input.fwd?.conversationId ?? null}::uuid, ${input.fwd?.messageId ?? null}::uuid,
        ${input.fwd?.authorId ?? null}::uuid, ${input.fwd?.threadRootId ?? null}::uuid,
        ${input.urgent}, ${mentioned}::jsonb, ${ever}::jsonb,
        ${input.createdAt}::timestamptz, ${input.createdAt}::timestamptz
      )
      ON CONFLICT (author_id, client_message_id) DO NOTHING
      RETURNING ${MESSAGE_COLS}
    `);
    return rows[0] ?? null;
  }

  /** Существующее сообщение по идемпотентной паре (replay-ветка). */
  async findExisting(
    authorId: string,
    clientMessageId: string,
    tx?: TransactionClient,
  ): Promise<MessageRow | null> {
    const client = this.client(tx);
    const rows = await client.$queryRaw<MessageRow[]>(Prisma.sql`
      SELECT ${MESSAGE_COLS} FROM messages
      WHERE author_id = ${authorId}::uuid AND client_message_id = ${clientMessageId}
      LIMIT 1
    `);
    return rows[0] ?? null;
  }

  /** Существующие сообщения автора по набору идемпотентных ключей (replay
   *  пересылки: копии одного запроса делят базовый ключ с суффиксами),
   *  порядок — seq (порядок блока пересылки). */
  async findExistingByKeys(
    authorId: string,
    clientMessageIds: string[],
    tx?: TransactionClient,
  ): Promise<MessageRow[]> {
    if (clientMessageIds.length === 0) return [];
    const client = this.client(tx);
    return client.$queryRaw<MessageRow[]>(Prisma.sql`
      SELECT ${MESSAGE_COLS} FROM messages
      WHERE author_id = ${authorId}::uuid AND client_message_id = ANY(${clientMessageIds}::text[])
      ORDER BY seq ASC
    `);
  }

  /** Одноразовая привязка загруженных вложений (неизвестные молча пропускаются).
   *  Возвращает привязанные строки (порядок по sort_order) — они нужны для
   *  DTO сообщения в payload события message_sent (раунд 3).
   *  renames (#146): файл переименован в окне отправки уже после загрузки —
   *  имя применяется здесь же, ДО чтения строк, чтобы DTO и событие несли
   *  актуальное имя. UPDATE скоупится message_id: чужие/непривязанные id
   *  клиента не задеваются (схема уже требует ids из attachmentIds). */
  async claimAttachments(
    messageId: string,
    attachmentIds: string[],
    ownerId: string,
    tx: TransactionClient,
    renames: ReadonlyArray<{ id: string; name: string }> = [],
  ): Promise<ClaimedAttachmentRow[]> {
    if (attachmentIds.length === 0) return [];
    // Атомарно проставляем conversation_id и message_seq из строки messages (#1465)
    // для O(log N) выборки сквозной медиа-галереи по составному partial-индексу.
    await tx.$executeRaw(Prisma.sql`
      UPDATE message_attachments ma
      SET message_id = m.id,
          conversation_id = m.conversation_id,
          message_seq = m.seq,
          sort_order = ord.ordinal - 1
      FROM messages m,
           unnest(${attachmentIds}::uuid[]) WITH ORDINALITY AS ord(id, ordinal)
      WHERE m.id = ${messageId}::uuid
        AND ma.id = ord.id
        AND ma.owner_id = ${ownerId}::uuid
        AND ma.message_id IS NULL
    `);
    if (renames.length > 0) {
      await tx.$executeRaw(Prisma.sql`
        UPDATE message_attachments ma
        SET name = r.name
        FROM unnest(
          ${renames.map((r) => r.id)}::uuid[],
          ${renames.map((r) => safeFileName(r.name))}::text[]
        ) AS r(id, name)
        WHERE ma.id = r.id AND ma.message_id = ${messageId}::uuid
          AND ma.owner_id = ${ownerId}::uuid
      `);
    }
    return tx.$queryRaw<ClaimedAttachmentRow[]>(Prisma.sql`
      SELECT id, file_id AS "fileId", name, size, mime, kind, width, height,
             duration_ms AS "durationMs", waveform,
             transcript_status AS "transcriptStatus", transcript_text AS "transcriptText",
             thumb_file_id AS "thumbFileId"
      FROM message_attachments
      WHERE message_id = ${messageId}::uuid
      ORDER BY sort_order ASC, id ASC
    `);
  }

  /**
   * Копии вложений пересылки: новые строки-метаданные с тем же `file_id` (внутри одного
   * домена приватности) либо в строгом режиме изоляции `opts.isolate = true` — только с
   * клонированными `file_id`/`thumb_file_id` из `opts.fileIdMap` без fail-open fallback
   * на оригинальные ID (#2006, ADR-0050). При `opts.stripTranscript = true` не копирует
   * `transcript_status`/`transcript_text` голосовых. Стикеры сохраняют глобальный `file_id`.
   */
  async copyAttachments(
    sourceMessageId: string,
    targetMessageId: string,
    tx: TransactionClient,
    opts?: {
      fileIdMap?: ReadonlyMap<string, string>;
      ownerId?: string;
      stripTranscript?: boolean;
      isolate?: boolean;
    },
  ): Promise<void> {
    const strip = opts?.stripTranscript === true;
    const isolate = opts?.isolate === true;
    const entries = opts?.fileIdMap ? [...opts.fileIdMap.entries()] : [];
    const ownerId = opts?.ownerId ?? null;

    if (entries.length === 0) {
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO message_attachments (
          id, message_id, conversation_id, message_seq, file_id, owner_id, name, size, mime, kind,
          width, height, duration_ms, waveform, transcript_status, transcript_text,
          thumb_file_id, sort_order, sticker_meta
        )
        SELECT gen_random_uuid(), tm.id, tm.conversation_id, tm.seq, ma.file_id, ma.owner_id,
               ma.name, ma.size, ma.mime, ma.kind, ma.width, ma.height, ma.duration_ms,
               ma.waveform,
               ${strip ? Prisma.sql`NULL` : Prisma.sql`ma.transcript_status`},
               ${strip ? Prisma.sql`NULL` : Prisma.sql`ma.transcript_text`},
               ma.thumb_file_id, ma.sort_order, ma.sticker_meta
        FROM message_attachments ma
        JOIN messages tm ON tm.id = ${targetMessageId}::uuid
        WHERE ma.message_id = ${sourceMessageId}::uuid
          ${isolate ? Prisma.sql`AND ma.kind = 'sticker'` : Prisma.empty}
      `);
      return;
    }

    const oldIds = entries.map(([oldId]) => oldId);
    const newIds = entries.map(([, newId]) => newId);
    await tx.$executeRaw(Prisma.sql`
      WITH id_map AS (
        SELECT old_id, new_id
        FROM unnest(${oldIds}::uuid[], ${newIds}::uuid[]) AS m(old_id, new_id)
      )
      INSERT INTO message_attachments (
        id, message_id, conversation_id, message_seq, file_id, owner_id, name, size, mime, kind,
        width, height, duration_ms, waveform, transcript_status, transcript_text,
        thumb_file_id, sort_order, sticker_meta
      )
      SELECT gen_random_uuid(), tm.id, tm.conversation_id, tm.seq,
             ${
               isolate
                 ? Prisma.sql`CASE WHEN ma.kind = 'sticker' THEN ma.file_id ELSE fm.new_id END`
                 : Prisma.sql`CASE WHEN ma.kind = 'sticker' THEN ma.file_id ELSE COALESCE(fm.new_id, ma.file_id) END`
             },
             CASE
               WHEN ma.kind <> 'sticker' AND fm.new_id IS NOT NULL AND ${ownerId}::uuid IS NOT NULL
                 THEN ${ownerId}::uuid
               ELSE ma.owner_id
             END,
             ma.name, ma.size, ma.mime, ma.kind, ma.width, ma.height, ma.duration_ms,
             ma.waveform,
             ${strip ? Prisma.sql`NULL` : Prisma.sql`ma.transcript_status`},
             ${strip ? Prisma.sql`NULL` : Prisma.sql`ma.transcript_text`},
             ${
               isolate
                 ? Prisma.sql`CASE WHEN ma.kind = 'sticker' THEN ma.thumb_file_id ELSE tm_map.new_id END`
                 : Prisma.sql`CASE WHEN ma.kind = 'sticker' THEN ma.thumb_file_id ELSE COALESCE(tm_map.new_id, ma.thumb_file_id) END`
             },
             ma.sort_order, ma.sticker_meta
      FROM message_attachments ma
      JOIN messages tm ON tm.id = ${targetMessageId}::uuid
      LEFT JOIN id_map fm ON fm.old_id = ma.file_id
      LEFT JOIN id_map tm_map ON tm_map.old_id = ma.thumb_file_id
      WHERE ma.message_id = ${sourceMessageId}::uuid
        ${isolate ? Prisma.sql`AND (ma.kind = 'sticker' OR fm.new_id IS NOT NULL)` : Prisma.empty}
    `);
  }

  /** Срочные сообщения автора за скользящие сутки (#100): лимит
   *  NOTIFY_URGENT_DAILY_LIMIT проверяется ДО вставки в транзакции отправки. */
  async countUrgentSentSince(
    authorId: string,
    since: Date,
    tx?: TransactionClient,
  ): Promise<number> {
    const client = this.client(tx);
    const rows = await client.$queryRaw<{ count: bigint }[]>(Prisma.sql`
      SELECT count(*) AS count FROM messages
      WHERE author_id = ${authorId}::uuid AND urgent AND created_at >= ${since}::timestamptz
    `);
    return Number(rows[0]?.count ?? 0);
  }

  /** Старейшая важная отправка автора за окно (#177: resetAt попапа молнии
   *  = она + 24ч — момент возврата лимита); null — отправок нет. */
  async findOldestUrgentSentSince(authorId: string, since: Date): Promise<Date | null> {
    const rows = await this.prisma.$queryRaw<{ oldest: Date | null }[]>(Prisma.sql`
      SELECT min(created_at) AS oldest FROM messages
      WHERE author_id = ${authorId}::uuid AND urgent AND created_at >= ${since}::timestamptz
    `);
    return rows[0]?.oldest ?? null;
  }

  /** Сериализация проверки лимита важных одного автора (#177, паттерн #195):
   *  count и INSERT в одной tx, но без лока два параллельных отправки на
   *  границе лимита оба проходят (TOCTOU). Advisory-лок КОНКРЕТНОГО автора —
   *  чужие отправки не ждут; держится до конца tx отправки. */
  async lockUrgentLimit(authorId: string, tx: TransactionClient): Promise<void> {
    await tx.$executeRaw(Prisma.sql`
      SELECT pg_advisory_xact_lock(177, hashtext(${authorId}::text))
    `);
  }

  /** Сериализация пачки файлов задачи по `batchId` ДО `SELECT FOR UPDATE` и `allocateSeqs` (#495, Р4):
   *  исключает дыры в `seq` и гонку при параллельной загрузке нескольких файлов одной пачки. */
  async lockTaskFilesBatch(
    conversationId: string,
    batchId: string,
    tx: TransactionClient,
  ): Promise<void> {
    const key = `sys:task-files:${conversationId}:${batchId}`;
    await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${key}::text))`);
  }

  /** Блокирует системное сообщение пачки файлов для дописывания (`FOR UPDATE`, #495, Р4). */
  async findSystemMessageForUpdate(
    conversationId: string,
    authorId: string,
    clientMessageId: string,
    tx: TransactionClient,
  ): Promise<MessageRow | null> {
    const rows = await tx.$queryRaw<MessageRow[]>(Prisma.sql`
      SELECT ${MESSAGE_COLS}
      FROM messages
      WHERE conversation_id = ${conversationId}::uuid
        AND author_id = ${authorId}::uuid
        AND client_message_id = ${clientMessageId}
        AND kind = 'system'
      FOR UPDATE
    `);
    return rows[0] ?? null;
  }

  /** Тихое обновление текста и payload системного сообщения пачки без смены `edited_at` (#495, Р4). */
  async updateSystemMessagePayload(
    messageId: string,
    text: string,
    payload: object,
    tx: TransactionClient,
  ): Promise<MessageRow | null> {
    const json = JSON.stringify(payload);
    const rows = await tx.$queryRaw<MessageRow[]>(Prisma.sql`
      UPDATE messages
      SET text = ${text}, payload = ${json}::jsonb, updated_at = now()
      WHERE id = ${messageId}::uuid
      RETURNING ${MESSAGE_COLS}
    `);
    return rows[0] ?? null;
  }
}
