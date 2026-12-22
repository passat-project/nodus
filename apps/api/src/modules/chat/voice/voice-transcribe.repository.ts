import { Injectable } from '@nestjs/common';
import type { VoiceTranscriptStatus } from '@nodus/contracts';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { Prisma } from '../../../generated/prisma/client.js';

/** Снимок голосового вложения для воркера транскрибации. */
export interface VoiceAttachmentJobTarget {
  id: string;
  messageId: string;
  conversationId: string;
  fileId: string;
  mime: string;
  durationMs: number | null;
  transcriptStatus: VoiceTranscriptStatus;
  transcriptText: string | null;
  deleted: boolean;
}

/** Строка живого голосового вложения с контекстом беседы для батчевой проверки приватности (#1711). */
export interface VoiceAttachmentCandidateRow extends UpdatedVoiceAttachmentRow {
  conversationType: string;
  letterId: string | null;
  taskId: string | null;
  projectId: string | null;
}

/** Затронутая строка вложения после массового обновления по `file_id`. */
export interface UpdatedVoiceAttachmentRow {
  attachmentId: string;
  messageId: string;
  conversationId: string;
}

/** Итог атомарной попытки перевода голосового в `pending` при ручном повторе. */
export type RetryVoiceMarkResult =
  | { kind: 'not_found' }
  | { kind: 'not_retryable'; reason: 'not_failed' | 'duration_exceeded' }
  | {
      kind: 'ok';
      attachmentId: string;
      fileId: string;
      transcriptStatus: VoiceTranscriptStatus;
      transcriptText: string | null;
      /** true — статус переведён в `pending`, нужно ставить задачу в очередь. */
      changed: boolean;
    };

/**
 * Репозиторий транскрибации голосовых сообщений (#1241, repository pattern):
 * единственная точка доступа к колонкам `transcript_status`/`transcript_text`
 * таблицы `message_attachments`. Обновление результата идёт по `file_id`,
 * чтобы пересланные копии того же голосового не зависали в `pending`.
 */
@Injectable()
export class VoiceTranscribeRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Переводит указанные голосовые вложения в `pending` внутри транзакции отправки. */
  async markAttachmentsPending(attachmentIds: string[], tx: TransactionClient): Promise<void> {
    if (attachmentIds.length === 0) return;
    await tx.$executeRaw(Prisma.sql`
      UPDATE message_attachments
      SET transcript_status = 'pending', transcript_text = NULL
      WHERE id = ANY(${attachmentIds}::uuid[])
        AND kind = 'voice'
    `);
  }

  /** Читает голосовое вложение с контекстом сообщения для воркера транскрибации. */
  async findAttachmentForTranscription(
    attachmentId: string,
  ): Promise<VoiceAttachmentJobTarget | null> {
    const rows = await this.prisma.$queryRaw<
      Array<{
        id: string;
        messageId: string | null;
        conversationId: string | null;
        fileId: string;
        mime: string;
        durationMs: number | null;
        transcriptStatus: string | null;
        transcriptText: string | null;
        deletedAt: Date | null;
        obliterated: boolean | null;
      }>
    >(Prisma.sql`
      SELECT ma.id, ma.message_id AS "messageId", m.conversation_id AS "conversationId",
             ma.file_id AS "fileId", ma.mime, ma.duration_ms AS "durationMs",
             ma.transcript_status AS "transcriptStatus", ma.transcript_text AS "transcriptText",
             m.deleted_at AS "deletedAt", m.obliterated
      FROM message_attachments ma
      LEFT JOIN messages m ON m.id = ma.message_id
      WHERE ma.id = ${attachmentId}::uuid AND ma.kind = 'voice'
      LIMIT 1
    `);
    const row = rows[0];
    if (!row || !row.messageId || !row.conversationId) return null;
    return {
      id: row.id,
      messageId: row.messageId,
      conversationId: row.conversationId,
      fileId: row.fileId,
      mime: row.mime,
      durationMs: row.durationMs,
      transcriptStatus: (row.transcriptStatus as VoiceTranscriptStatus | null) ?? 'none',
      transcriptText: row.transcriptText,
      deleted: row.deletedAt !== null || row.obliterated === true,
    };
  }

  /**
   * Возвращает живые голосовые вложения с данным `file_id` вместе с контекстом
   * беседы для батчевой проверки приватности без N+1 (ADR-0050, #1711).
   */
  async findLiveCandidatesByFileId(
    fileId: string,
    status: 'ready' | 'failed',
    tx: TransactionClient,
  ): Promise<VoiceAttachmentCandidateRow[]> {
    const guard =
      status === 'failed'
        ? Prisma.sql`AND COALESCE(ma.transcript_status, 'none') <> 'ready'`
        : Prisma.empty;
    return tx.$queryRaw<VoiceAttachmentCandidateRow[]>(Prisma.sql`
      SELECT ma.id AS "attachmentId",
             ma.message_id AS "messageId",
             m.conversation_id AS "conversationId",
             c.type AS "conversationType",
             c.letter_id AS "letterId",
             c.task_id AS "taskId",
             c.project_id AS "projectId"
      FROM message_attachments ma
      INNER JOIN messages m ON m.id = ma.message_id
      INNER JOIN conversations c ON c.id = m.conversation_id
      WHERE ma.file_id = ${fileId}::uuid
        AND ma.kind = 'voice'
        AND m.deleted_at IS NULL
        AND NOT m.obliterated
        ${guard}
      LIMIT 500
    `);
  }

  /**
   * Записывает результат транскрибации (`ready` или `failed`) для указанных
   * `attachmentIds` (после отсева конфиденциальных бесед, ADR-0050, #1711).
   */
  async applyTranscriptionByAttachmentIds(
    attachmentIds: readonly string[],
    status: 'ready' | 'failed',
    text: string | null,
    tx: TransactionClient,
  ): Promise<UpdatedVoiceAttachmentRow[]> {
    if (attachmentIds.length === 0) return [];
    const guard =
      status === 'failed'
        ? Prisma.sql`AND COALESCE(ma.transcript_status, 'none') <> 'ready'`
        : Prisma.empty;
    return tx.$queryRaw<UpdatedVoiceAttachmentRow[]>(Prisma.sql`
      UPDATE message_attachments ma
      SET transcript_status = ${status},
          transcript_text = ${status === 'ready' ? text : null}
      FROM messages m
      WHERE ma.message_id = m.id
        AND ma.id = ANY(${attachmentIds}::uuid[])
        AND ma.kind = 'voice'
        AND m.deleted_at IS NULL
        AND NOT m.obliterated
        ${guard}
      RETURNING ma.id AS "attachmentId",
                ma.message_id AS "messageId",
                m.conversation_id AS "conversationId"
    `);
  }

  /** Сбрасывает статус и текст расшифровки у голосовых вложений (ADR-0050, #1711). */
  async clearAttachmentsTranscript(
    attachmentIds: readonly string[],
    tx: TransactionClient,
  ): Promise<void> {
    if (attachmentIds.length === 0) return;
    await tx.$executeRaw(Prisma.sql`
      UPDATE message_attachments
      SET transcript_status = 'none', transcript_text = NULL
      WHERE id = ANY(${attachmentIds}::uuid[])
        AND kind = 'voice'
    `);
  }

  /**
   * Записывает результат транскрибации (`ready` или `failed`) для всех живых
   * голосовых вложений с данным `file_id` (оригинал + пересланные копии).
   * При `failed` уже готовые строки (`ready`) не затираются.
   */
  async applyTranscriptionByFileId(
    fileId: string,
    status: 'ready' | 'failed',
    text: string | null,
    tx: TransactionClient,
  ): Promise<UpdatedVoiceAttachmentRow[]> {
    const guard =
      status === 'failed'
        ? Prisma.sql`AND COALESCE(ma.transcript_status, 'none') <> 'ready'`
        : Prisma.empty;
    return tx.$queryRaw<UpdatedVoiceAttachmentRow[]>(Prisma.sql`
      UPDATE message_attachments ma
      SET transcript_status = ${status},
          transcript_text = ${status === 'ready' ? text : null}
      FROM messages m
      WHERE ma.message_id = m.id
        AND ma.file_id = ${fileId}::uuid
        AND ma.kind = 'voice'
        AND m.deleted_at IS NULL
        AND NOT m.obliterated
        ${guard}
      RETURNING ma.id AS "attachmentId",
                ma.message_id AS "messageId",
                m.conversation_id AS "conversationId"
    `);
  }

  /**
   * Атомарный CAS-переход для ручного повтора (`POST .../transcribe`):
   * - `ready` или `pending` → возвращает актуальное состояние без новой задачи;
   * - `none` → отказ (`not_retryable`, повтор разрешён строго из `failed`);
   * - `durationMs > maxDurationMs` → отказ (`duration_exceeded`, соблюдаем лимит GPU);
   * - `failed` в пределах лимита → переводит в `pending` и возвращает `changed: true`.
   */
  async tryMarkForRetry(
    conversationId: string,
    messageId: string,
    attachmentId: string,
    maxDurationMs: number,
    tx: TransactionClient,
  ): Promise<RetryVoiceMarkResult> {
    const rows = await tx.$queryRaw<
      Array<{
        id: string;
        fileId: string;
        durationMs: number | null;
        transcriptStatus: string | null;
        transcriptText: string | null;
      }>
    >(Prisma.sql`
      SELECT ma.id, ma.file_id AS "fileId", ma.duration_ms AS "durationMs",
             ma.transcript_status AS "transcriptStatus",
             ma.transcript_text AS "transcriptText"
      FROM message_attachments ma
      INNER JOIN messages m ON m.id = ma.message_id
      WHERE ma.id = ${attachmentId}::uuid
        AND ma.message_id = ${messageId}::uuid
        AND m.conversation_id = ${conversationId}::uuid
        AND ma.kind = 'voice'
        AND m.deleted_at IS NULL
        AND NOT m.obliterated
      FOR UPDATE OF ma
    `);
    const row = rows[0];
    if (!row) return { kind: 'not_found' };

    const current = (row.transcriptStatus as VoiceTranscriptStatus | null) ?? 'none';
    if (current === 'ready' || current === 'pending') {
      return {
        kind: 'ok',
        attachmentId: row.id,
        fileId: row.fileId,
        transcriptStatus: current,
        transcriptText: row.transcriptText,
        changed: false,
      };
    }

    if (current !== 'failed') {
      return { kind: 'not_retryable', reason: 'not_failed' };
    }
    if (row.durationMs !== null && row.durationMs > maxDurationMs) {
      return { kind: 'not_retryable', reason: 'duration_exceeded' };
    }

    await tx.$executeRaw(Prisma.sql`
      UPDATE message_attachments
      SET transcript_status = 'pending', transcript_text = NULL
      WHERE id = ${row.id}::uuid
    `);

    return {
      kind: 'ok',
      attachmentId: row.id,
      fileId: row.fileId,
      transcriptStatus: 'pending',
      transcriptText: null,
      changed: true,
    };
  }
}
