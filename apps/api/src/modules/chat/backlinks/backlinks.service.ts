import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ENTITY_MENTION_LIMITS,
  stripRichTextToPlain,
  type AuthUser,
  type BacklinksCount,
  type BacklinksPage,
  type EntityBacklinkItem,
  type EntityMentionKind,
  type ListBacklinksQuery,
} from '@nodus/contracts';
import { z } from 'zod';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { decodeCursor, encodeCursor } from '../../../core/pagination/cursor.util.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import {
  LETTER_CHAT_READER,
  type LetterChatReader,
} from '../../correspondence/ports/letter-chat-reader.port.js';
import { NODE_REF_READER, type NodeRefReader } from '../../projects/ports/node-ref-reader.port.js';
import {
  PROJECT_CHAT_READER,
  PROJECT_READER,
  type ProjectChatReader,
  type ProjectReader,
} from '../../projects/ports/project-reader.port.js';
import { TASK_CHAT_READER, type TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import { CHAT_MEMBERSHIP_READER, type ChatMembershipReader } from '../membership-reader.port.js';
import {
  BacklinksRepository,
  type BacklinkCursor,
  type BacklinkQueryRow,
} from './backlinks.repository.js';

/** Строгая проверка ISO-даты курсора (до 6 знаков микросекунд, UTC `Z`, без года `0000` — защита от PG 22007). */
const BACKLINK_CURSOR_ISO_RE = /^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;

const backlinkCursorSchema = z.object({
  createdAt: z.iso.datetime().regex(BACKLINK_CURSOR_ISO_RE),
  messageId: z.uuid(),
});

/** Безопасная обрезка сниппета до 240 символов по границе слова без разрыва токенов `portal://...` / `?cards=...`. */
export function buildBacklinkSnippet(rawText: string): string {
  const plain = stripRichTextToPlain(rawText);
  const max = ENTITY_MENTION_LIMITS.snippetLength;
  if (plain.length <= max) return plain;

  const sliced = plain.slice(0, max);
  const lastSpace = sliced.lastIndexOf(' ');
  // Если в конце среза оказался неполный токен ссылки — режем до пробела перед ним.
  const tail = lastSpace >= 0 ? sliced.slice(lastSpace + 1) : sliced;
  if (
    lastSpace > 0 &&
    (tail.includes('portal://') ||
      tail.includes('http://') ||
      tail.includes('https://') ||
      lastSpace > max * 0.6)
  ) {
    return `${sliced.slice(0, lastSpace).trimEnd()}…`;
  }
  return `${sliced.trimEnd()}…`;
}

/**
 * Сервис раздела «Обратные ссылки» (#1395, Р8):
 * обеспечивает двойной замок приватности:
 * 1) Замок 1 — проверяет фичефлаг модуля-цели и право зрителя видеть саму сущность (404 без оракула);
 * 2) Замок 2 — фильтрует исходные беседы строго по `CHAT_MEMBERSHIP_READER.readableConversationIds(viewerId)`
 *    одним и тем же SQL-предикатом в `count` и `list` (личные и закрытые чаты невидимы посторонним).
 */
@Injectable()
export class BacklinksService {
  constructor(
    private readonly repo: BacklinksRepository,
    private readonly flags: FeatureFlagService,
    @Inject(CHAT_MEMBERSHIP_READER) private readonly memberships: ChatMembershipReader,
    @Inject(USER_PROFILE_READER) private readonly userProfiles: UserProfileReader,
    @Inject(TASK_CHAT_READER) private readonly taskChat: TaskChatReader,
    @Inject(LETTER_CHAT_READER) private readonly letterChat: LetterChatReader,
    @Inject(PROJECT_CHAT_READER) private readonly projectChat: ProjectChatReader,
    @Inject(NODE_REF_READER) private readonly nodeRef: NodeRefReader,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
  ) {}

  /** Загружает доступные зрителю беседы с исключением скрытых секретных проектов (#1709). */
  private async resolveReadableConversationIds(actor: AuthUser): Promise<string[]> {
    const hiddenProjectIds = this.projects
      ? (await this.projects.viewScopeFor(actor)).hiddenProjectIds
      : undefined;
    return this.memberships.readableConversationIds(
      actor.id,
      hiddenProjectIds && hiddenProjectIds.length > 0 ? { hiddenProjectIds } : undefined,
    );
  }

  /** Количество видимых зрителю обратных ссылок на целевую сущность. */
  async count(
    actor: AuthUser,
    entityKind: EntityMentionKind,
    entityId: string,
  ): Promise<BacklinksCount> {
    await this.assertTargetVisible(actor, entityKind, entityId);
    const readableIds = await this.resolveReadableConversationIds(actor);
    const count = await this.repo.countVisible(entityKind, entityId, readableIds);
    return { count };
  }

  /** Курсорная страница видимых зрителю обратных ссылок (новые сверху). */
  async list(actor: AuthUser, query: ListBacklinksQuery): Promise<BacklinksPage> {
    await this.assertTargetVisible(actor, query.entityKind, query.entityId);
    const cursor: BacklinkCursor | null = query.cursor
      ? decodeCursor(query.cursor, backlinkCursorSchema)
      : null;
    const readableIds = await this.resolveReadableConversationIds(actor);
    const { rows, hasMore } = await this.repo.listVisible(
      query.entityKind,
      query.entityId,
      readableIds,
      { cursor, limit: query.limit },
    );

    const items = await this.hydrateRows(rows, actor);
    const last = rows[rows.length - 1];
    return {
      items,
      nextCursor:
        hasMore && last
          ? encodeCursor({ createdAt: last.createdAtIso, messageId: last.messageId })
          : null,
    };
  }

  /** Замок 1: фичефлаг модуля-владельца + видимость целевой сущности (иначе 404 без оракула). */
  private async assertTargetVisible(
    actor: AuthUser,
    entityKind: EntityMentionKind,
    entityId: string,
  ): Promise<void> {
    switch (entityKind) {
      case 'task': {
        if (!(await this.flags.isEnabled('tasks'))) {
          throw DomainException.notFound('Entity not found');
        }
        const ok = await this.taskChat.canView(entityId, actor);
        if (!ok) throw DomainException.notFound('Entity not found');
        return;
      }
      case 'letter': {
        if (!(await this.flags.isEnabled('correspondence'))) {
          throw DomainException.notFound('Entity not found');
        }
        const ok = await this.letterChat.canView(entityId, actor);
        if (!ok) throw DomainException.notFound('Entity not found');
        return;
      }
      case 'project': {
        if (!(await this.flags.isEnabled('projects'))) {
          throw DomainException.notFound('Entity not found');
        }
        const ok = await this.projectChat.canView(entityId, actor);
        if (!ok) throw DomainException.notFound('Entity not found');
        return;
      }
      case 'project_node': {
        if (!(await this.flags.isEnabled('projects'))) {
          throw DomainException.notFound('Entity not found');
        }
        const preview = await this.nodeRef.findVisiblePreview(actor, entityId);
        if (!preview) throw DomainException.notFound('Entity not found');
        return;
      }
    }
  }

  /** Батч-гидрация авторов, проектов и заголовков исходных бесед без N+1 запросов. */
  private async hydrateRows(
    rows: readonly BacklinkQueryRow[],
    actor: AuthUser,
  ): Promise<EntityBacklinkItem[]> {
    if (rows.length === 0) return [];

    const directConvIds = rows
      .filter((r) => r.conversationType === 'direct')
      .map((r) => r.conversationId);
    const peerByConv = await this.repo.directPeerIds(directConvIds, actor.id);

    const userIds = new Set<string>();
    const projectIds = new Set<string>();
    const taskIds = new Set<string>();
    const letterIds = new Set<string>();
    const nodeIds = new Set<string>();

    for (const row of rows) {
      userIds.add(row.authorId);
      const peerId = peerByConv.get(row.conversationId);
      if (peerId) userIds.add(peerId);
      if (row.conversationProjectId) projectIds.add(row.conversationProjectId);
      if (row.conversationTaskId) taskIds.add(row.conversationTaskId);
      if (row.conversationLetterId) letterIds.add(row.conversationLetterId);
      if (row.conversationNodeId) nodeIds.add(row.conversationNodeId);
    }

    const [profiles, projects, tasks, letters, nodes] = await Promise.all([
      this.userProfiles.findRefs([...userIds]),
      // Fail-closed по видимости секретных проектов (#1711): `refsFor` скрывает названия
      // секретных проектов, в которых зритель не участвует и не имеет `project.view_secret`.
      projectIds.size > 0 && this.projects
        ? this.projects.refsFor(actor, [...projectIds])
        : Promise.resolve([]),
      taskIds.size > 0 ? this.taskChat.refs([...taskIds]) : Promise.resolve([]),
      letterIds.size > 0 ? this.letterChat.refs([...letterIds]) : Promise.resolve([]),
      nodeIds.size > 0 ? this.nodeRef.refs([...nodeIds]) : Promise.resolve([]),
    ]);

    const userById = new Map(profiles.map((u) => [u.id, u]));
    const projectById = new Map(projects.map((p) => [p.id, p]));
    const taskById = new Map(tasks.map((t) => [t.id, t]));
    const letterById = new Map(letters.map((l) => [l.id, l]));
    const nodeById = new Map(nodes.map((n) => [n.id, n]));

    return rows.map((row) => {
      const authorProfile = userById.get(row.authorId);
      const projectName = row.conversationProjectId
        ? (projectById.get(row.conversationProjectId)?.name ?? null)
        : null;

      let conversationTitle = row.conversationTitle ?? 'Чат';
      switch (row.conversationType) {
        case 'direct': {
          const peerId = peerByConv.get(row.conversationId);
          conversationTitle = peerId
            ? (userById.get(peerId)?.displayName ?? 'Личный чат')
            : 'Заметки';
          break;
        }
        case 'project_channel':
          conversationTitle = row.conversationTitle ?? 'Канал';
          break;
        case 'project_chat':
          conversationTitle = row.conversationTitle ?? 'Общий чат';
          break;
        case 'project_node': {
          const node = row.conversationNodeId ? nodeById.get(row.conversationNodeId) : undefined;
          conversationTitle = node?.name ?? row.conversationTitle ?? 'Папка';
          break;
        }
        case 'task': {
          const task = row.conversationTaskId ? taskById.get(row.conversationTaskId) : undefined;
          conversationTitle = task
            ? `ПП-${task.number} ${task.title}`.trim()
            : (row.conversationTitle ?? 'Задача');
          break;
        }
        case 'letter': {
          const letter = row.conversationLetterId
            ? letterById.get(row.conversationLetterId)
            : undefined;
          conversationTitle = letter
            ? [letter.regNumber, letter.subject].filter(Boolean).join(' ')
            : (row.conversationTitle ?? 'Письмо');
          break;
        }
        case 'group':
          conversationTitle = row.conversationTitle ?? 'Группа';
          break;
      }

      return {
        id: row.id,
        messageId: row.messageId,
        conversationId: row.conversationId,
        conversationType: row.conversationType,
        conversationTitle,
        projectName,
        threadRootId: row.threadRootId,
        author: {
          id: row.authorId,
          displayName: authorProfile?.displayName ?? 'Сотрудник',
          avatarUrl: authorProfile?.avatarUrl ?? null,
        },
        snippet: buildBacklinkSnippet(row.messageText),
        source: row.source,
        createdAt: row.createdAt.toISOString(),
      };
    });
  }
}
