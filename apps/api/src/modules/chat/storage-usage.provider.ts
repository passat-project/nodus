import { Inject, Injectable, Optional } from '@nestjs/common';
import type { StorageSource } from '@nodus/contracts';

import { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import type {
  StorageCleanupCandidateBucket,
  StorageFileUsageRecord,
  StorageUsageContributor,
} from '../../core/ports/storage-usage.port.js';
import { mergeStorageUsage } from '../../core/ports/storage-usage.registry.js';
import { Prisma } from '../../generated/prisma/client.js';
import {
  LETTER_CHAT_READER,
  type LetterChatReader,
} from '../correspondence/ports/letter-chat-reader.port.js';
import { PROJECT_READER, type ProjectReader } from '../projects/ports/project-reader.port.js';
import { TASK_CHAT_READER, type TaskChatReader } from '../tasks/ports/task-chat-reader.port.js';
import { LinkPreviewRepository } from './link-previews/link-preview.repository.js';

/** Порог в часах, после которого непривязанная загрузка в трее чата считается брошенной (#1238 F5). */
const UNCLAIMED_ATTACHMENT_HOURS = 48;

interface ChatAttachmentUsageRow {
  fileId: string;
  conversationId: string;
  type: string;
  title: string | null;
  letterId: string | null;
  taskId: string | null;
  projectId: string | null;
  userMin: string | null;
  userMax: string | null;
}

interface ConfidentialSets {
  letters: Set<string>;
  tasks: Set<string>;
  projects: Set<string>;
}

/** Классифицирует беседу сообщения в источник хранилища и безопасную подпись контекста. */
function classifyConversation(row: ChatAttachmentUsageRow): {
  source: StorageSource;
  contextLabel: string;
} {
  if (row.type === 'direct') {
    const isNotes = row.userMin !== null && row.userMin === row.userMax;
    return { source: 'direct_chat', contextLabel: isNotes ? 'Избранное' : 'Личный чат' };
  }
  if (row.type === 'task') return { source: 'task', contextLabel: row.title ?? 'Чат задачи' };
  if (row.type === 'letter') {
    return { source: 'letter_chat', contextLabel: row.title ?? 'Чат письма' };
  }
  if (row.type === 'project_channel' || row.projectId !== null) {
    return { source: 'project', contextLabel: row.title ?? 'Проект' };
  }
  return { source: 'group_chat', contextLabel: row.title ?? 'Групповой чат' };
}

/** Определяет, относится ли вложение к конфиденциальному письму, задаче или секретному проекту. */
function isAttachmentConfidential(row: ChatAttachmentUsageRow, conf: ConfidentialSets): boolean {
  if (row.letterId && conf.letters.has(row.letterId)) return true;
  if (row.taskId && conf.tasks.has(row.taskId)) return true;
  if (row.projectId && conf.projects.has(row.projectId)) return true;
  return false;
}

/**
 * Контрибьютор принадлежности файлов модуля `chat` (#1238, I3/I6, ADR-0050):
 * классифицирует вложения сообщений, аватары бесед, стикеры и картинки превью ссылок;
 * помечает `confidential: true` вложения чатов конфиденциальных писем/задач и
 * секретных проектов через read-порты владельцев (fail-closed); отдаёт брошенные
 * загрузки (>48 ч) и просроченные превью ссылок для безопасной уборки.
 */
@Injectable()
export class ChatStorageUsageContributor implements StorageUsageContributor {
  readonly storageUsageSource = 'chat';

  constructor(
    private readonly prisma: PrismaService,
    private readonly linkPreviews: LinkPreviewRepository,
    @Optional() @Inject(LETTER_CHAT_READER) private readonly letterChat?: LetterChatReader,
    @Optional() @Inject(TASK_CHAT_READER) private readonly taskChat?: TaskChatReader,
    @Optional() @Inject(PROJECT_READER) private readonly projectReader?: ProjectReader,
  ) {}

  async inspectFileIds(
    fileIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Map<string, StorageFileUsageRecord>> {
    const map = new Map<string, StorageFileUsageRecord>();
    if (fileIds.length === 0) return map;
    const db = tx ?? this.prisma;

    const [attRows, avatarRows, stickerRows, previewRows] = await Promise.all([
      db.$queryRaw<ChatAttachmentUsageRow[]>(Prisma.sql`
        SELECT ma.file_id AS "fileId", c.id AS "conversationId", c.type, c.title,
               c.letter_id AS "letterId", c.task_id AS "taskId", c.project_id AS "projectId",
               c.user_min AS "userMin", c.user_max AS "userMax"
        FROM message_attachments ma
        INNER JOIN messages m ON m.id = ma.message_id
        INNER JOIN conversations c ON c.id = m.conversation_id
        WHERE ma.file_id = ANY(${fileIds}::uuid[]) AND m.deleted_at IS NULL
      `),
      db.$queryRaw<Array<{ fileId: string; id: string; title: string | null }>>(Prisma.sql`
        SELECT avatar_file_id AS "fileId", id, title FROM conversations
        WHERE avatar_file_id = ANY(${fileIds}::uuid[])
      `),
      db.$queryRaw<Array<{ fileId: string; packId: string; title: string }>>(Prisma.sql`
        SELECT s.file_id AS "fileId", p.id AS "packId", p.title
        FROM stickers s
        INNER JOIN sticker_packs p ON p.id = s.pack_id
        WHERE s.file_id = ANY(${fileIds}::uuid[]) AND p.deleted_at IS NULL
      `),
      db.$queryRaw<Array<{ fileId: string }>>(Prisma.sql`
        SELECT image_file_id AS "fileId" FROM link_previews
        WHERE image_file_id = ANY(${fileIds}::uuid[])
        UNION
        SELECT favicon_file_id AS "fileId" FROM link_previews
        WHERE favicon_file_id = ANY(${fileIds}::uuid[])
      `),
    ]);

    const conf = await this.resolveConfidentialSets(attRows, tx);
    for (const rec of this.buildRecords(attRows, avatarRows, stickerRows, previewRows, conf)) {
      map.set(rec.fileId, mergeStorageUsage(map.get(rec.fileId), rec));
    }
    return map;
  }

  async collectAll(): Promise<StorageFileUsageRecord[]> {
    const [attRows, avatarRows, stickerRows, previewRows] = await Promise.all([
      // Без DISTINCT ON: все строки сводятся детерминированно в StorageUsageRegistry.collectAll
      // с сохранением приоритета источников и объединением `confidential` по OR.
      this.prisma.$queryRaw<ChatAttachmentUsageRow[]>(Prisma.sql`
        SELECT ma.file_id AS "fileId", c.id AS "conversationId", c.type, c.title,
               c.letter_id AS "letterId", c.task_id AS "taskId", c.project_id AS "projectId",
               c.user_min AS "userMin", c.user_max AS "userMax"
        FROM message_attachments ma
        INNER JOIN messages m ON m.id = ma.message_id
        INNER JOIN conversations c ON c.id = m.conversation_id
        WHERE m.deleted_at IS NULL
      `),
      this.prisma.$queryRaw<Array<{ fileId: string; id: string; title: string | null }>>(Prisma.sql`
        SELECT avatar_file_id AS "fileId", id, title FROM conversations
        WHERE avatar_file_id IS NOT NULL
      `),
      this.prisma.$queryRaw<Array<{ fileId: string; packId: string; title: string }>>(Prisma.sql`
        SELECT s.file_id AS "fileId", p.id AS "packId", p.title
        FROM stickers s
        INNER JOIN sticker_packs p ON p.id = s.pack_id
        WHERE p.deleted_at IS NULL
      `),
      this.prisma.$queryRaw<Array<{ fileId: string }>>(Prisma.sql`
        SELECT image_file_id AS "fileId" FROM link_previews WHERE image_file_id IS NOT NULL
        UNION
        SELECT favicon_file_id AS "fileId" FROM link_previews WHERE favicon_file_id IS NOT NULL
      `),
    ]);

    const conf = await this.resolveConfidentialSets(attRows);
    return this.buildRecords(attRows, avatarRows, stickerRows, previewRows, conf);
  }

  /** Кандидаты уборки: брошенные загрузки (>48 ч) и просроченные картинки превью ссылок (#1238 F4/F5). */
  async collectCleanupCandidates(): Promise<StorageCleanupCandidateBucket[]> {
    const [unclaimedRows, expiredPreviewIds] = await Promise.all([
      this.prisma.$queryRaw<Array<{ fileId: string }>>(Prisma.sql`
        SELECT DISTINCT file_id AS "fileId"
        FROM message_attachments
        WHERE message_id IS NULL
          AND created_at < NOW() - make_interval(hours => ${UNCLAIMED_ATTACHMENT_HOURS})
      `),
      this.linkPreviews.findExpiredImageFileIds(),
    ]);

    return [
      { kind: 'unclaimed-and-exports', fileIds: unclaimedRows.map((r) => r.fileId) },
      { kind: 'stale-avatars-and-previews', fileIds: expiredPreviewIds },
    ];
  }

  /** Уборка строк брошенных загрузок чата или просроченных картинок `link_previews`. */
  async runCleanup(
    kind: 'unclaimed-and-exports' | 'stale-avatars-and-previews',
  ): Promise<{ fileIds: string[] }> {
    if (kind === 'unclaimed-and-exports') {
      const deleted = await this.prisma.$queryRaw<Array<{ fileId: string }>>(Prisma.sql`
        DELETE FROM message_attachments
        WHERE message_id IS NULL
          AND created_at < NOW() - make_interval(hours => ${UNCLAIMED_ATTACHMENT_HOURS})
        RETURNING file_id AS "fileId"
      `);
      return { fileIds: [...new Set(deleted.map((r) => r.fileId))] };
    }
    const previewFileIds = await this.linkPreviews.clearExpiredImageFileIds();
    return { fileIds: previewFileIds };
  }

  /** Батч-определение конфиденциальных писем, задач и секретных проектов (fail-closed). */
  private async resolveConfidentialSets(
    rows: readonly ChatAttachmentUsageRow[],
    tx?: TransactionClient,
  ): Promise<ConfidentialSets> {
    const letterIds = [
      ...new Set(rows.map((r) => r.letterId).filter((v): v is string => v !== null)),
    ];
    const taskIds = [...new Set(rows.map((r) => r.taskId).filter((v): v is string => v !== null))];
    const projectIds = [
      ...new Set(rows.map((r) => r.projectId).filter((v): v is string => v !== null)),
    ];

    const [letters, tasks, projectStates] = await Promise.all([
      letterIds.length === 0
        ? Promise.resolve(new Set<string>())
        : this.letterChat
          ? this.letterChat.textDeniedLetterIds(letterIds, tx)
          : Promise.resolve(new Set(letterIds)),
      taskIds.length === 0
        ? Promise.resolve(new Set<string>())
        : this.taskChat?.confidentialTaskIds
          ? this.taskChat.confidentialTaskIds(taskIds, tx)
          : Promise.resolve(new Set(taskIds)),
      projectIds.length === 0
        ? Promise.resolve(new Map<string, { visibility: 'open' | 'secret' }>())
        : this.projectReader
          ? this.projectReader.knowledgeStates(projectIds)
          : Promise.resolve(null),
    ]);

    const projects = new Set<string>();
    if (projectStates === null) {
      for (const id of projectIds) projects.add(id);
    } else {
      for (const [id, st] of projectStates) {
        if (st.visibility === 'secret') projects.add(id);
      }
    }
    return { letters, tasks, projects };
  }

  private buildRecords(
    attRows: readonly ChatAttachmentUsageRow[],
    avatarRows: ReadonlyArray<{ fileId: string; id: string; title: string | null }>,
    stickerRows: ReadonlyArray<{ fileId: string; packId: string; title: string }>,
    previewRows: ReadonlyArray<{ fileId: string }>,
    conf: ConfidentialSets,
  ): StorageFileUsageRecord[] {
    const records: StorageFileUsageRecord[] = [];
    for (const r of attRows) {
      const { source, contextLabel } = classifyConversation(r);
      records.push({
        fileId: r.fileId,
        source,
        contextId: r.conversationId,
        contextLabel,
        locked: false,
        confidential: isAttachmentConfidential(r, conf),
      });
    }
    for (const r of avatarRows) {
      records.push({
        fileId: r.fileId,
        source: 'avatar',
        contextId: r.id,
        contextLabel: r.title ?? 'Аватар беседы',
        locked: false,
        confidential: false,
      });
    }
    for (const r of stickerRows) {
      records.push({
        fileId: r.fileId,
        source: 'sticker',
        contextId: r.packId,
        contextLabel: r.title,
        locked: false,
        confidential: false,
      });
    }
    for (const r of previewRows) {
      records.push({
        fileId: r.fileId,
        source: 'link_preview',
        contextId: null,
        contextLabel: null,
        locked: false,
        confidential: false,
      });
    }
    return records;
  }
}
