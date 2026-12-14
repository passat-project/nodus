import { Injectable } from '@nestjs/common';
import type { VaultCounts } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { AttachmentDtoRow } from '../messages/message-attachment.dto.js';
import type { VaultKind } from '../vault/vault-kinds.js';

export interface ProjectConversationScopeRow {
  id: string;
  type: string;
  task_id: string | null;
  letter_id: string | null;
  node_id: string | null;
  /** Признак членства пользователя в беседе (для двойного предиката видимости/конфиденциальности). */
  is_member: boolean;
  image_count: number;
  video_count: number;
  audio_count: number;
  document_count: number;
  link_count: number;
}

export interface ProjectAttachmentRow extends AttachmentDtoRow {
  conversationId: string;
  sortOrder: number;
  messageId: string;
  threadRootId: string | null;
  authorId: string;
  messageCreatedAt: Date;
}

export interface ProjectLinkRow {
  conversationId: string;
  messageId: string;
  threadRootId: string | null;
  position: number;
  url: string;
  authorId: string;
  messageCreatedAt: Date;
}

export interface ProjectVaultCursor {
  at: string;
  m: string;
  o: number;
}

/** Суммирует счётчики `conversation_vault_stats` по разрешённым беседам проекта. */
export function aggregateVaultCounts(rows: readonly ProjectConversationScopeRow[]): VaultCounts {
  const counts: VaultCounts = { image: 0, video: 0, audio: 0, document: 0, link: 0 };
  for (const r of rows) {
    counts.image += r.image_count;
    counts.video += r.video_count;
    counts.audio += r.audio_count;
    counts.document += r.document_count;
    counts.link += r.link_count;
  }
  return counts;
}

/** Возвращает счётчик выбранной категории витрины для конкретной беседы. */
export function countForVaultType(
  row: ProjectConversationScopeRow,
  type: VaultKind | 'link',
): number {
  if (type === 'image') return row.image_count;
  if (type === 'video') return row.video_count;
  if (type === 'audio') return row.audio_count;
  if (type === 'document') return row.document_count;
  return row.link_count;
}

/**
 * Репозиторий агрегированной витрины проекта (#1510):
 * изолирует SQL-чтение бесед проекта, счётчиков `conversation_vault_stats`,
 * вложений и ссылок (repository pattern: `PrismaService` только в `*.repository.ts`).
 */
@Injectable()
export class ProjectVaultRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Возвращает только беседы проекта с ненулевыми счётчиками `conversation_vault_stats`
   * вместе с их счётчиками и флагом членства пользователя (#1510):
   * избавляет от выгрузки всех задач/писем проекта и отдельного запроса `sumCounts`.
   */
  findNonEmptyConversations(
    userId: string,
    projectId: string,
  ): Promise<ProjectConversationScopeRow[]> {
    return this.prisma.$queryRaw<ProjectConversationScopeRow[]>(Prisma.sql`
      SELECT
        c.id, c.type, c.task_id, c.letter_id, c.node_id,
        (cm.user_id IS NOT NULL) AS is_member,
        vs.image_count::int AS image_count,
        vs.video_count::int AS video_count,
        vs.audio_count::int AS audio_count,
        vs.document_count::int AS document_count,
        vs.link_count::int AS link_count
      FROM conversations c
      JOIN conversation_vault_stats vs ON vs.conversation_id = c.id
      LEFT JOIN conversation_members cm
        ON cm.conversation_id = c.id AND cm.user_id = ${userId}::uuid
      WHERE c.project_id = ${projectId}::uuid
        AND (vs.image_count + vs.video_count + vs.audio_count + vs.document_count + vs.link_count) > 0
        AND c.type IN ('project_channel', 'project_chat', 'project_node', 'task', 'letter')
    `);
  }

  /** Страница вложений по всем разрешённым веткам проекта с keyset-курсором. */
  listAttachments(
    conversationIds: readonly string[],
    kind: VaultKind,
    limit: number,
    cursor: ProjectVaultCursor | null,
  ): Promise<ProjectAttachmentRow[]> {
    const kindFilter =
      kind === 'image'
        ? Prisma.sql`a.kind = 'image'`
        : kind === 'video'
          ? Prisma.sql`(a.kind = 'video' OR (a.kind = 'file' AND a.mime LIKE 'video/%'))`
          : kind === 'audio'
            ? Prisma.sql`(a.kind = 'voice' OR (a.kind = 'file' AND a.mime LIKE 'audio/%'))`
            : Prisma.sql`a.kind = 'file' AND a.mime NOT LIKE 'video/%' AND a.mime NOT LIKE 'audio/%'`;
    const cursorWhere = cursor
      ? Prisma.sql`AND (m.created_at < ${cursor.at}::timestamptz
          OR (m.created_at = ${cursor.at}::timestamptz AND m.id < ${cursor.m}::uuid)
          OR (m.created_at = ${cursor.at}::timestamptz AND m.id = ${cursor.m}::uuid AND a.sort_order > ${cursor.o}::int))`
      : Prisma.empty;
    return this.prisma.$queryRaw<ProjectAttachmentRow[]>(Prisma.sql`
      SELECT
        m.conversation_id AS "conversationId",
        a.id, a.file_id AS "fileId", a.name, a.size, a.mime, a.kind,
        a.width, a.height, a.duration_ms AS "durationMs", a.waveform,
        a.transcript_status AS "transcriptStatus", a.transcript_text AS "transcriptText",
        a.thumb_file_id AS "thumbFileId", a.sort_order AS "sortOrder",
        m.id AS "messageId", m.thread_root_id AS "threadRootId",
        m.author_id AS "authorId", m.created_at AS "messageCreatedAt"
      FROM message_attachments a
      JOIN messages m ON m.id = a.message_id
      WHERE m.conversation_id = ANY(${[...conversationIds]}::uuid[])
        AND ${kindFilter}
        AND m.deleted_at IS NULL AND NOT m.obliterated
        ${cursorWhere}
      ORDER BY m.created_at DESC, m.id DESC, a.sort_order ASC
      LIMIT ${limit + 1}
    `);
  }

  /** Страница ссылок по всем разрешённым веткам проекта с keyset-курсором. */
  listLinks(
    conversationIds: readonly string[],
    limit: number,
    cursor: ProjectVaultCursor | null,
  ): Promise<ProjectLinkRow[]> {
    const cursorWhere = cursor
      ? Prisma.sql`AND (m.created_at < ${cursor.at}::timestamptz
          OR (m.created_at = ${cursor.at}::timestamptz AND m.id < ${cursor.m}::uuid)
          OR (m.created_at = ${cursor.at}::timestamptz AND m.id = ${cursor.m}::uuid AND l.position > ${cursor.o}::int))`
      : Prisma.empty;
    return this.prisma.$queryRaw<ProjectLinkRow[]>(Prisma.sql`
      SELECT
        l.conversation_id AS "conversationId", l.message_id AS "messageId",
        l.thread_root_id AS "threadRootId", l.position, l.url,
        l.author_id AS "authorId", m.created_at AS "messageCreatedAt"
      FROM message_links l
      JOIN messages m ON m.id = l.message_id
      WHERE l.conversation_id = ANY(${[...conversationIds]}::uuid[])
        AND m.deleted_at IS NULL AND NOT m.obliterated
        ${cursorWhere}
      ORDER BY m.created_at DESC, m.id DESC, l.position ASC
      LIMIT ${limit + 1}
    `);
  }
}
