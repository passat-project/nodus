import { Inject, Injectable, Optional } from '@nestjs/common';
import { z } from 'zod';
import {
  ui,
  type ConversationVaultPage,
  type ListProjectVaultQuery,
  type UserRef,
  type VaultCounts,
  type VaultItem,
} from '@nodus/contracts';

import { SignedUrlService } from '../../../core/crypto/signed-url.service.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { decodeCursor, encodeCursor } from '../../../core/pagination/cursor.util.js';
import {
  FILE_OBJECT_READER,
  type FileObjectReader,
} from '../../../core/ports/file-object-reader.port.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import {
  LETTER_CHAT_READER,
  type LetterChatReader,
} from '../../correspondence/ports/letter-chat-reader.port.js';
import {
  PROJECT_CHAT_READER,
  type ProjectChatReader,
} from '../../projects/ports/project-reader.port.js';
import { TASK_CHAT_READER, type TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import { isActiveProjectRosterMember } from '../conversations/roster-active.helper.js';
import { LinkPreviewService } from '../link-previews/link-preview.service.js';
import { normalizeUrl } from '../link-previews/url-normalize.js';
import { toAttachmentDto } from '../messages/message-attachment.dto.js';
import type { VaultKind } from '../vault/vault-kinds.js';
import {
  aggregateVaultCounts,
  countForVaultType,
  ProjectVaultRepository,
  type ProjectConversationScopeRow,
} from './project-vault.repository.js';

const projectVaultCursorSchema = z.object({
  at: z.iso.datetime(),
  m: z.uuid(),
  o: z.number().int().min(0).max(2_147_483_647),
});

/**
 * Агрегированная витрина панели «О проекте» (#1510):
 * собирает вложения и ссылки по всем доступным пользователю веткам проекта
 * (`Канал + Общий чат + Папки + Задачи + Письма`) с жёсткой изоляцией
 * конфиденциальных и чужих ограниченных сущностей (I8, 404 без оракула).
 */
@Injectable()
export class ProjectVaultService {
  constructor(
    private readonly repo: ProjectVaultRepository,
    private readonly signedUrls: SignedUrlService,
    private readonly linkPreviews: LinkPreviewService,
    @Inject(PROJECT_CHAT_READER) private readonly projects: ProjectChatReader,
    @Inject(USER_PROFILE_READER) private readonly userProfiles: UserProfileReader,
    @Optional() @Inject(TASK_CHAT_READER) private readonly taskChat?: TaskChatReader,
    @Optional() @Inject(LETTER_CHAT_READER) private readonly letterChat?: LetterChatReader,
    @Optional() @Inject(FILE_OBJECT_READER) private readonly fileReader?: FileObjectReader,
  ) {}

  /** Суммарные счётчики витрины по всем доступным веткам проекта. */
  async counts(
    actor: { id: string; permissions: readonly string[] },
    projectId: string,
  ): Promise<VaultCounts> {
    const allowed = await this.resolveAllowedConversations(actor, projectId);
    return aggregateVaultCounts(allowed);
  }

  /** Страница вложений или ссылок всех доступных веток проекта с подписью источника. */
  async list(
    actor: { id: string; permissions: readonly string[] },
    projectId: string,
    query: ListProjectVaultQuery,
  ): Promise<ConversationVaultPage> {
    const allowed = await this.resolveAllowedConversations(actor, projectId);
    const counts = aggregateVaultCounts(allowed);
    const ids = allowed.filter((c) => countForVaultType(c, query.type) > 0).map((c) => c.id);
    if (ids.length === 0) return { items: [], nextCursor: null, counts };

    const cursor = query.cursor ? decodeCursor(query.cursor, projectVaultCursorSchema) : null;
    if (query.type === 'link') {
      const rows = await this.repo.listLinks(ids, query.limit, cursor);
      const hasMore = rows.length > query.limit;
      const page = hasMore ? rows.slice(0, query.limit) : rows;
      const [authors, previews, labels] = await Promise.all([
        this.authorRefs(new Set(page.map((r) => r.authorId))),
        this.linkPreviews.previewsForUrls(
          page.map((r) => r.url),
          page.map((r) => ({
            conversationId: r.conversationId,
            messageId: r.messageId,
            rawUrl: r.url,
            authorId: r.authorId,
          })),
        ),
        this.sourceLabels(allowed, new Set(page.map((r) => r.conversationId))),
      ]);
      const items: VaultItem[] = page.map((row) => ({
        type: 'link',
        messageId: row.messageId,
        conversationId: row.conversationId,
        threadRootId: row.threadRootId,
        author: this.authorRef(authors, row.authorId),
        createdAt: row.messageCreatedAt.toISOString(),
        sourceLabel: labels.get(row.conversationId) ?? null,
        url: row.url,
        preview: previews.get(normalizeUrl(row.url) ?? '') ?? null,
      }));
      const last = page.at(-1);
      return {
        items,
        nextCursor:
          hasMore && last
            ? encodeCursor({
                at: last.messageCreatedAt.toISOString(),
                m: last.messageId,
                o: last.position,
              })
            : null,
        counts,
      };
    }

    const kind: VaultKind = query.type;
    const rows = await this.repo.listAttachments(ids, kind, query.limit, cursor);
    const hasMore = rows.length > query.limit;
    const page = hasMore ? rows.slice(0, query.limit) : rows;
    const aliveIds =
      this.fileReader && page.length > 0
        ? new Set((await this.fileReader.refs(page.map((r) => r.fileId))).map((ref) => ref.id))
        : null;
    const visible = aliveIds ? page.filter((r) => aliveIds.has(r.fileId)) : page;
    const [authors, labels] = await Promise.all([
      this.authorRefs(new Set(visible.map((r) => r.authorId))),
      this.sourceLabels(allowed, new Set(visible.map((r) => r.conversationId))),
    ]);
    const items: VaultItem[] = visible.map((row) => ({
      type: kind,
      messageId: row.messageId,
      conversationId: row.conversationId,
      threadRootId: row.threadRootId,
      author: this.authorRef(authors, row.authorId),
      createdAt: row.messageCreatedAt.toISOString(),
      sourceLabel: labels.get(row.conversationId) ?? null,
      attachment: toAttachmentDto(row, this.signedUrls),
    }));
    const last = page.at(-1);
    return {
      items,
      nextCursor:
        hasMore && last
          ? encodeCursor({
              at: last.messageCreatedAt.toISOString(),
              m: last.messageId,
              o: last.sortOrder,
            })
          : null,
      counts,
    };
  }

  /** Вычисляет доступные непустые беседы проекта с двойным предикатом видимости и конфиденциальности (fail-closed). */
  private async resolveAllowedConversations(
    actor: { id: string; permissions: readonly string[] },
    projectId: string,
  ): Promise<ProjectConversationScopeRow[]> {
    if (!(await this.projects.canView(projectId, actor))) {
      throw DomainException.notFound('Project not found');
    }
    const roster = await this.projects.roster(projectId);
    if (!isActiveProjectRosterMember(roster, actor.id)) {
      throw DomainException.notFound('Project not found');
    }

    const candidates = await this.repo.findNonEmptyConversations(actor.id, projectId);
    if (candidates.length === 0) return [];

    const candidateTaskIds = candidates.flatMap((c) =>
      c.type === 'task' && c.task_id ? [c.task_id] : [],
    );
    const candidateLetterIds = candidates.flatMap((c) =>
      c.type === 'letter' && c.letter_id ? [c.letter_id] : [],
    );

    const [visibleTaskIds, visibleLetterIds] = await Promise.all([
      candidateTaskIds.length > 0 && this.taskChat?.visibleTaskIdsInProject
        ? this.taskChat.visibleTaskIdsInProject(actor, projectId, candidateTaskIds)
        : Promise.resolve([]),
      candidateLetterIds.length > 0 && this.letterChat?.visibleLetterIdsInProject
        ? this.letterChat.visibleLetterIdsInProject(actor, projectId, candidateLetterIds)
        : Promise.resolve([]),
    ]);
    // Для не-участников витрины скрываем также `restricted`-задачи и незарегистрированные письма (#1711).
    const [confTasks, confLetters] = await Promise.all([
      visibleTaskIds.length > 0 && this.taskChat?.nonPublicTaskIds
        ? this.taskChat.nonPublicTaskIds(visibleTaskIds)
        : visibleTaskIds.length > 0 && this.taskChat?.confidentialTaskIds
          ? this.taskChat.confidentialTaskIds(visibleTaskIds)
          : Promise.resolve(new Set<string>()),
      visibleLetterIds.length > 0 && this.letterChat?.nonPublicLetterIds
        ? this.letterChat.nonPublicLetterIds(visibleLetterIds)
        : visibleLetterIds.length > 0 && this.letterChat
          ? this.letterChat.textDeniedLetterIds(visibleLetterIds)
          : Promise.resolve(new Set<string>()),
    ]);
    const visibleTaskSet = new Set(visibleTaskIds);
    const visibleLetterSet = new Set(visibleLetterIds);

    return candidates.filter((c) => {
      if (c.type === 'project_channel' || c.type === 'project_chat' || c.type === 'project_node') {
        return true;
      }
      if (c.type === 'task') {
        return Boolean(
          c.task_id && visibleTaskSet.has(c.task_id) && (c.is_member || !confTasks.has(c.task_id)),
        );
      }
      if (c.type === 'letter') {
        return Boolean(
          c.letter_id &&
          visibleLetterSet.has(c.letter_id) &&
          (c.is_member || !confLetters.has(c.letter_id)),
        );
      }
      return false;
    });
  }

  /** Строит подписи веток-источников только для бесед текущей страницы выдачи. */
  private async sourceLabels(
    allAllowed: readonly ProjectConversationScopeRow[],
    usedIds: Set<string>,
  ): Promise<Map<string, string>> {
    const used = allAllowed.filter((c) => usedIds.has(c.id));
    const taskIds = used.flatMap((c) => (c.task_id ? [c.task_id] : []));
    const letterIds = used.flatMap((c) => (c.letter_id ? [c.letter_id] : []));
    const nodeIds = used.flatMap((c) => (c.node_id ? [c.node_id] : []));
    const [tasks, letters, nodes] = await Promise.all([
      taskIds.length > 0 && this.taskChat ? this.taskChat.refs(taskIds) : Promise.resolve([]),
      letterIds.length > 0 && this.letterChat
        ? this.letterChat.refs(letterIds)
        : Promise.resolve([]),
      nodeIds.length > 0 && this.projects.nodeRefs
        ? this.projects.nodeRefs(nodeIds)
        : Promise.resolve([]),
    ]);
    const taskMap = new Map(tasks.map((t) => [t.id, `#${t.number} ${t.title}`]));
    const letterMap = new Map(
      letters.map((l) => [
        l.id,
        l.regNumber
          ? `${l.regNumber} · ${l.subject ?? ''}`.trim()
          : (l.subject ?? ui.chat.projectSpace.feedKindLetter),
      ]),
    );
    const nodeMap = new Map(nodes.map((n) => [n.id, n.name]));
    const labels = new Map<string, string>();
    for (const c of used) {
      if (c.type === 'project_channel') labels.set(c.id, ui.chat.projectSpace.feedKindChannel);
      else if (c.type === 'project_chat') labels.set(c.id, ui.chat.projectSpace.feedKindGeneral);
      else if (c.type === 'project_node') {
        const name = c.node_id ? nodeMap.get(c.node_id) : undefined;
        labels.set(
          c.id,
          name
            ? `${ui.chat.projectSpace.feedKindFolder} · ${name}`
            : ui.chat.projectSpace.feedKindFolder,
        );
      } else if (c.type === 'task') {
        const name = c.task_id ? taskMap.get(c.task_id) : undefined;
        labels.set(
          c.id,
          name ? `${ui.chat.projectSpace.feedKindTask} ${name}` : ui.chat.projectSpace.feedKindTask,
        );
      } else if (c.type === 'letter') {
        const name = c.letter_id ? letterMap.get(c.letter_id) : undefined;
        labels.set(
          c.id,
          name
            ? `${ui.chat.projectSpace.feedKindLetter} · ${name}`
            : ui.chat.projectSpace.feedKindLetter,
        );
      }
    }
    return labels;
  }

  private async authorRefs(ids: Set<string>): Promise<Map<string, UserRef>> {
    const map = new Map<string, UserRef>();
    if (ids.size === 0) return map;
    for (const ref of await this.userProfiles.findRefs([...ids])) map.set(ref.id, ref);
    return map;
  }

  private authorRef(authors: Map<string, UserRef>, id: string): UserRef {
    return authors.get(id) ?? { id, displayName: 'Пользователь', avatarUrl: null };
  }
}
