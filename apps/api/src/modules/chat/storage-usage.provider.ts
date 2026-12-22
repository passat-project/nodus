import { Inject, Injectable, Optional } from '@nestjs/common';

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
import {
  classifyConversation,
  resolveRowPrivacyDomains,
  type ChatAttachmentUsageRow,
  type ChatAvatarUsageRow,
  type ConfidentialSets,
} from './storage-usage.helpers.js';

/** Порог в часах, после которого непривязанная загрузка в трее чата считается брошенной (#1238 F5). */
const UNCLAIMED_ATTACHMENT_HOURS = 48;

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
      // Включаем удалённые сообщения (`m.deleted_at IS NOT NULL`), чтобы файлы в 30-дневной
      // корзине не теряли домен приватности (#1709); при этом удалённые помечаются `deletedContextOnly`.
      db.$queryRaw<ChatAttachmentUsageRow[]>(Prisma.sql`
        SELECT ma.file_id AS "fileId", c.id AS "conversationId", c.type, c.visibility, c.title,
               c.letter_id AS "letterId", c.task_id AS "taskId", c.project_id AS "projectId",
               c.user_min AS "userMin", c.user_max AS "userMax",
               (m.deleted_at IS NOT NULL) AS "deletedMessage"
        FROM message_attachments ma
        INNER JOIN messages m ON m.id = ma.message_id
        INNER JOIN conversations c ON c.id = m.conversation_id
        WHERE ma.file_id = ANY(${fileIds}::uuid[])
      `),
      db.$queryRaw<ChatAvatarUsageRow[]>(Prisma.sql`
        SELECT avatar_file_id AS "fileId", id, type, visibility, title,
               project_id AS "projectId", letter_id AS "letterId", task_id AS "taskId"
        FROM conversations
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

    const conf = await this.resolveConfidentialSets([...attRows, ...avatarRows], tx);
    for (const rec of this.buildRecords(attRows, avatarRows, stickerRows, previewRows, conf)) {
      map.set(rec.fileId, mergeStorageUsage(map.get(rec.fileId), rec));
    }
    return map;
  }

  async collectAll(): Promise<StorageFileUsageRecord[]> {
    const [attRows, avatarRows, stickerRows, previewRows] = await Promise.all([
      this.prisma.$queryRaw<ChatAttachmentUsageRow[]>(Prisma.sql`
        SELECT ma.file_id AS "fileId", c.id AS "conversationId", c.type, c.visibility, c.title,
               c.letter_id AS "letterId", c.task_id AS "taskId", c.project_id AS "projectId",
               c.user_min AS "userMin", c.user_max AS "userMax",
               (m.deleted_at IS NOT NULL) AS "deletedMessage"
        FROM message_attachments ma
        INNER JOIN messages m ON m.id = ma.message_id
        INNER JOIN conversations c ON c.id = m.conversation_id
      `),
      this.prisma.$queryRaw<ChatAvatarUsageRow[]>(Prisma.sql`
        SELECT avatar_file_id AS "fileId", id, type, visibility, title,
               project_id AS "projectId", letter_id AS "letterId", task_id AS "taskId"
        FROM conversations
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

    const conf = await this.resolveConfidentialSets([...attRows, ...avatarRows]);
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

  /** Батч-определение конфиденциальных писем, задач и секретных проектов (fail-closed, #1709). */
  private async resolveConfidentialSets(
    rows: ReadonlyArray<{
      letterId: string | null;
      taskId: string | null;
      projectId: string | null;
    }>,
    tx?: TransactionClient,
  ): Promise<ConfidentialSets> {
    const letterIds = [
      ...new Set(rows.map((r) => r.letterId).filter((v): v is string => v !== null)),
    ];
    const taskIds = [...new Set(rows.map((r) => r.taskId).filter((v): v is string => v !== null))];
    const projectIds = [
      ...new Set(rows.map((r) => r.projectId).filter((v): v is string => v !== null)),
    ];

    const [letterStates, fallbackLetters, tasks] = await Promise.all([
      letterIds.length > 0 && this.letterChat?.letterPrivacyStates
        ? this.letterChat.letterPrivacyStates(letterIds, tx)
        : Promise.resolve(null),
      letterIds.length > 0 && !this.letterChat?.letterPrivacyStates
        ? this.letterChat
          ? this.letterChat.textDeniedLetterIds(letterIds, tx)
          : Promise.resolve(new Set(letterIds))
        : Promise.resolve(new Set<string>()),
      taskIds.length === 0
        ? Promise.resolve(new Set<string>())
        : this.taskChat?.confidentialTaskIds
          ? this.taskChat.confidentialTaskIds(taskIds, tx)
          : Promise.resolve(new Set(taskIds)),
    ]);

    const letters = new Set<string>(fallbackLetters);
    const letterProjectById = new Map<string, string>();
    if (letterStates) {
      for (const id of letterIds) {
        const st = letterStates.get(id);
        if (!st || st.confidential || st.registeredAt === null || st.deletedAt !== null) {
          letters.add(id);
        }
        if (st?.projectId) letterProjectById.set(id, st.projectId);
      }
    }

    const allProjectIds = [...new Set([...projectIds, ...letterProjectById.values()])];
    const projectStates =
      allProjectIds.length === 0
        ? new Map<string, { visibility: 'open' | 'secret' }>()
        : this.projectReader
          ? await this.projectReader.knowledgeStates(allProjectIds, tx)
          : null;

    // Fail-closed (#1709): если проект отсутствует в Map (в т.ч. при выключенном флаге `projects`),
    // считаем его секретным (`visibility !== 'open'`).
    const projects = new Set<string>();
    if (projectStates === null) {
      for (const id of allProjectIds) projects.add(id);
    } else {
      for (const id of allProjectIds) {
        if (projectStates.get(id)?.visibility !== 'open') projects.add(id);
      }
    }
    const letterSecretProjects = new Set<string>();
    for (const [lid, pid] of letterProjectById) {
      if (projects.has(pid)) letterSecretProjects.add(lid);
    }
    return { letters, letterSecretProjects, tasks, projects };
  }

  private buildRecords(
    attRows: readonly ChatAttachmentUsageRow[],
    avatarRows: readonly ChatAvatarUsageRow[],
    stickerRows: ReadonlyArray<{ fileId: string; packId: string; title: string }>,
    previewRows: ReadonlyArray<{ fileId: string }>,
    conf: ConfidentialSets,
  ): StorageFileUsageRecord[] {
    const records: StorageFileUsageRecord[] = [];
    for (const r of attRows) {
      const domains = resolveRowPrivacyDomains(r, conf);
      const confidential = domains.length > 0;
      // Для удалённых сообщений возвращаем запись только если контекст приватный
      // (чтобы в корзине не терялся домен приватности, не мешая обычной уборке).
      if (r.deletedMessage && !confidential) continue;
      const { source, contextLabel } = classifyConversation(r, confidential);
      records.push({
        fileId: r.fileId,
        source,
        contextId: r.conversationId,
        contextLabel,
        locked: false,
        confidential,
        ...(confidential ? { privacyDomains: domains } : {}),
        ...(r.deletedMessage ? { deletedContextOnly: true } : {}),
      });
    }
    for (const r of avatarRows) {
      const domains = resolveRowPrivacyDomains(r, conf);
      const confidential = domains.length > 0;
      // Для конфиденциальных бесед и закрытых групп/каналов не раскрываем сырое название (#1711).
      const hideTitle = confidential || r.visibility === 'closed';
      records.push({
        fileId: r.fileId,
        source: 'avatar',
        contextId: r.id,
        contextLabel: hideTitle ? 'Аватар беседы' : (r.title ?? 'Аватар беседы'),
        locked: false,
        confidential,
        ...(confidential ? { privacyDomains: domains } : {}),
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
