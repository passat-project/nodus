import { Injectable } from '@nestjs/common';
import type { GalleryDirection, GalleryKind, GalleryScope } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { AttachmentDtoRow } from '../messages/message-attachment.dto.js';

/**
 * Репозиторий сквозной медиа-галереи чата (#1465): двунаправленная keyset-выборка
 * изображений и видео по неизменяемому составному ключу `(message_seq, sort_order)`
 * поверх partial-индекса `message_attachments_conv_media_seq_order_idx`.
 * Вынесен из `VaultRepository` ради соблюдения лимита ответственности (I5).
 */

/** Строка элемента медиа-галереи: поля вложения + контекст и подпись сообщения. */
export interface GalleryAttachmentRow extends AttachmentDtoRow {
  sortOrder: number;
  messageId: string;
  threadRootId: string | null;
  seq: bigint;
  authorId: string;
  messageCreatedAt: Date;
  caption: string;
  textFormat: string;
}

/** Курсор сквозной галереи: порядковый номер сообщения и индекс вложения внутри него. */
export interface GalleryCursor {
  s: bigint;
  o: number;
}

/** Фильтры области и вида медиа для выборки сквозной галереи. */
export interface GalleryQueryScope {
  kind: GalleryKind;
  scope: GalleryScope;
  threadRootId: string | null;
}

const GALLERY_COLS = Prisma.sql`
  a.id, a.file_id AS "fileId", a.name, a.size, a.mime, a.kind,
  a.width, a.height, a.duration_ms AS "durationMs", a.waveform,
  a.transcript_status AS "transcriptStatus", a.transcript_text AS "transcriptText",
  a.thumb_file_id AS "thumbFileId",
  a.sort_order AS "sortOrder",
  m.id AS "messageId", m.thread_root_id AS "threadRootId", m.seq,
  m.author_id AS "authorId", m.created_at AS "messageCreatedAt",
  m.text AS "caption", m.text_format AS "textFormat"
`;

/** SQL-предикат вида медиа: совпадает с условием partial-индекса message_attachments. */
function mediaKindFilter(kind: GalleryKind): Prisma.Sql {
  if (kind === 'image') return Prisma.sql`a.kind = 'image'`;
  if (kind === 'video') {
    return Prisma.sql`(a.kind = 'video' OR (a.kind = 'file' AND a.mime LIKE 'video/%'))`;
  }
  return Prisma.sql`(a.kind = 'image' OR a.kind = 'video' OR (a.kind = 'file' AND a.mime LIKE 'video/%'))`;
}

/** SQL-предикат области (вся беседа, только корневые посты канала или конкретный тред). */
function galleryScopeFilter(scope: GalleryScope, threadRootId: string | null): Prisma.Sql {
  if (scope === 'root') return Prisma.sql`m.thread_root_id IS NULL`;
  if (scope === 'thread') {
    if (!threadRootId) return Prisma.sql`FALSE`;
    return Prisma.sql`(m.thread_root_id = ${threadRootId}::uuid OR m.id = ${threadRootId}::uuid)`;
  }
  return Prisma.sql`TRUE`;
}

@Injectable()
export class VaultGalleryRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Находит якорное вложение в пределах беседы, вида и области галереи.
   * Возвращает null, если вложение не найдено, удалено или принадлежит другой беседе/треду.
   */
  async findAnchor(
    conversationId: string,
    attachmentId: string,
    opts: GalleryQueryScope,
  ): Promise<GalleryAttachmentRow | null> {
    const kindSql = mediaKindFilter(opts.kind);
    const scopeSql = galleryScopeFilter(opts.scope, opts.threadRootId);
    const rows = await this.prisma.$queryRaw<GalleryAttachmentRow[]>(Prisma.sql`
      SELECT ${GALLERY_COLS}
      FROM message_attachments a
      JOIN messages m ON m.id = a.message_id
      WHERE a.id = ${attachmentId}::uuid
        AND a.message_id IS NOT NULL
        AND a.conversation_id = ${conversationId}::uuid
        AND a.message_seq IS NOT NULL
        AND m.conversation_id = ${conversationId}::uuid
        AND m.deleted_at IS NULL
        AND NOT m.obliterated
        AND ${kindSql}
        AND ${scopeSql}
      LIMIT 1
    `);
    return rows[0] ?? null;
  }

  /**
   * Читает срез галереи относительно курсора в указанном направлении (`older` или `newer`).
   * Всегда возвращает строки в строгом хронологическом порядке (`seq ASC, sort_order ASC`).
   */
  async listSlice(
    conversationId: string,
    opts: GalleryQueryScope & { limit: number },
    cursor: GalleryCursor | null,
    direction: GalleryDirection,
  ): Promise<{ rows: GalleryAttachmentRow[]; hasMore: boolean }> {
    const kindSql = mediaKindFilter(opts.kind);
    const scopeSql = galleryScopeFilter(opts.scope, opts.threadRootId);

    if (direction === 'older') {
      const cursorSql = cursor
        ? Prisma.sql`AND (a.message_seq, a.sort_order) < (${cursor.s.toString()}::bigint, ${cursor.o}::int)`
        : Prisma.empty;
      const rows = await this.prisma.$queryRaw<GalleryAttachmentRow[]>(Prisma.sql`
        SELECT ${GALLERY_COLS}
        FROM message_attachments a
        JOIN messages m ON m.id = a.message_id
        WHERE a.message_id IS NOT NULL
          AND a.conversation_id = ${conversationId}::uuid
          AND a.message_seq IS NOT NULL
          AND m.conversation_id = ${conversationId}::uuid
          AND m.deleted_at IS NULL
          AND NOT m.obliterated
          AND ${kindSql}
          AND ${scopeSql}
          ${cursorSql}
        ORDER BY a.message_seq DESC, a.sort_order DESC
        LIMIT ${opts.limit + 1}
      `);
      const hasMore = rows.length > opts.limit;
      const page = hasMore ? rows.slice(0, opts.limit) : rows;
      // Разворачиваем в хронологический порядок ASC (старее → новее).
      return { rows: page.reverse(), hasMore };
    }

    const cursorSql = cursor
      ? Prisma.sql`AND (a.message_seq, a.sort_order) > (${cursor.s.toString()}::bigint, ${cursor.o}::int)`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<GalleryAttachmentRow[]>(Prisma.sql`
      SELECT ${GALLERY_COLS}
      FROM message_attachments a
      JOIN messages m ON m.id = a.message_id
      WHERE a.message_id IS NOT NULL
        AND a.conversation_id = ${conversationId}::uuid
        AND a.message_seq IS NOT NULL
        AND m.conversation_id = ${conversationId}::uuid
        AND m.deleted_at IS NULL
        AND NOT m.obliterated
        AND ${kindSql}
        AND ${scopeSql}
        ${cursorSql}
      ORDER BY a.message_seq ASC, a.sort_order ASC
      LIMIT ${opts.limit + 1}
    `);
    const hasMore = rows.length > opts.limit;
    return { rows: hasMore ? rows.slice(0, opts.limit) : rows, hasMore };
  }
}
