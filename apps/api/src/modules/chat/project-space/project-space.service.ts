import { Inject, Injectable, Optional } from '@nestjs/common';
import { z } from 'zod';
import {
  EMPTY_UNREAD_BUCKETS,
  totalUnreadBuckets,
  type ListProjectFeedQuery,
  type ListProjectMessengerQuery,
  type Paginated,
  type PatchProjectMessengerBody,
  type PatchProjectMessengerResult,
  type ProjectColor,
  type ProjectFeedCard,
  type ProjectMessengerItem,
  type ProjectMessengerPreview,
  type ProjectNodeChatRef,
  type ProjectNodesSummary,
  type UserRef,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { decodeCursor, encodeCursor } from '../../../core/pagination/cursor.util.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import {
  LETTER_CHAT_READER,
  type LetterChatReader,
  type LetterFeedMeta,
} from '../../correspondence/ports/letter-chat-reader.port.js';
import {
  PROJECT_CHAT_READER,
  type ProjectChatReader,
} from '../../projects/ports/project-reader.port.js';
import {
  TASK_CHAT_READER,
  type TaskChatReader,
  type TaskFeedMeta,
} from '../../tasks/ports/task-chat-reader.port.js';
import { ProjectChatService } from '../project-chat/project-chat.service.js';
import { ProjectFeedRepository, type ProjectFeedCandidateRow } from './project-feed.repository.js';
import {
  buildProjectFeedCard,
  buildProjectListPreview,
  type FeedCardMetadataMaps,
} from './project-space.mappers.js';
import { ProjectSpaceRepository, type ProjectLastPreviewRow } from './project-space.repository.js';

const feedCursorSchema = z.object({ at: z.iso.datetime(), id: z.string().uuid() });
const projectsCursorSchema = z.object({ offset: z.number().int().min(0) });

/** Актор-пользователь для проверок видимости в пространстве проекта. */
export interface ProjectSpaceActor {
  id: string;
  permissions: readonly string[];
}

/**
 * Сервис пространства проекта в мессенджере (#456): список проектов вкладки
 * «Проекты», закрепление/отключение звука проекта, общая «Лента» объекта (`ASC`,
 * 1 ветка = 1 карточка, ≤ 2 превью) и сводка живых папок (`nodes-summary`).
 */
@Injectable()
export class ProjectSpaceService {
  constructor(
    private readonly repo: ProjectSpaceRepository,
    private readonly feedRepo: ProjectFeedRepository,
    private readonly projectChat: ProjectChatService,
    private readonly txRunner: TransactionRunner,
    @Inject(PROJECT_CHAT_READER) private readonly projects: ProjectChatReader,
    @Inject(USER_PROFILE_READER) private readonly userProfiles: UserProfileReader,
    @Optional() @Inject(TASK_CHAT_READER) private readonly taskChat?: TaskChatReader,
    @Optional() @Inject(LETTER_CHAT_READER) private readonly letterChat?: LetterChatReader,
  ) {}

  /** Список проектов-участий для вкладки «Проекты» (`GET /chat/projects`). */
  async listProjects(
    actor: ProjectSpaceActor,
    query: ListProjectMessengerQuery,
  ): Promise<Paginated<ProjectMessengerItem>> {
    const states = (await this.projects.userProjectStates?.(actor.id)) ?? [];
    if (states.length === 0) return { items: [], nextCursor: null };

    const needle = query.search?.trim().toLowerCase();
    const filtered = needle
      ? states.filter(
          (p) =>
            p.name.toLowerCase().includes(needle) ||
            (p.code?.toLowerCase().includes(needle) ?? false),
        )
      : states;
    if (filtered.length === 0) return { items: [], nextCursor: null };

    const ids = filtered.map((p) => p.id);
    const [aggregates, previews] = await Promise.all([
      this.repo.projectListAggregates(actor.id, ids),
      this.repo.projectLastPreviews(actor.id, ids),
    ]);

    const visible = filtered.filter((p) => {
      if (query.includeClosed || needle) return true;
      const agg = aggregates.get(p.id);
      return !p.closed || (agg ? totalUnreadBuckets(agg.unread) : 0) > 0;
    });

    visible.sort((a, b) => {
      const aggA = aggregates.get(a.id);
      const aggB = aggregates.get(b.id);
      const pinDiff = Number(aggB?.pinned ?? false) - Number(aggA?.pinned ?? false);
      if (pinDiff !== 0) return pinDiff;
      const timeA = aggA?.lastActivityAt?.getTime() ?? -1;
      const timeB = aggB?.lastActivityAt?.getTime() ?? -1;
      if (timeA !== timeB) return timeB - timeA;
      return a.name.localeCompare(b.name, 'ru');
    });

    const offset = query.cursor ? decodeCursor(query.cursor, projectsCursorSchema).offset : 0;
    const page = visible.slice(offset, offset + query.limit);
    const nextCursor =
      offset + query.limit < visible.length ? encodeCursor({ offset: offset + query.limit }) : null;

    const previewMap = await this.hydrateListPreviews(
      page
        .map((p) => previews.get(p.id))
        .filter((v): v is ProjectLastPreviewRow => v !== undefined),
    );

    const items: ProjectMessengerItem[] = page.map((p) => {
      const agg = aggregates.get(p.id);
      return {
        id: p.id,
        name: p.name,
        code: p.code,
        color: p.color as ProjectColor,
        ...(p.icon ? { icon: p.icon as ProjectMessengerItem['icon'] } : {}),
        closed: p.closed,
        hasFolders: p.hasFolders,
        pinned: agg?.pinned ?? false,
        muted: agg?.muted ?? false,
        unread: agg?.unread ?? { ...EMPTY_UNREAD_BUCKETS },
        lastActivityAt: agg?.lastActivityAt ? agg.lastActivityAt.toISOString() : null,
        lastPreview: previewMap.get(p.id) ?? null,
      };
    });
    return { items, nextCursor };
  }

  /** Закрепление и звук проекта на `project_chat` и `project_channel` одновременно. */
  async patchProject(
    actor: ProjectSpaceActor,
    projectId: string,
    body: PatchProjectMessengerBody,
  ): Promise<PatchProjectMessengerResult> {
    await this.assertProjectMember(projectId, actor);
    await this.projectChat.syncAll(projectId, actor.id);
    return this.txRunner.run((tx) => this.repo.setProjectPinMute(tx, projectId, actor.id, body));
  }

  /** Общая «Лента» проекта (`GET /chat/projects/:projectId/feed`): `ASC` (свежее внизу). */
  async feed(
    actor: ProjectSpaceActor,
    projectId: string,
    query: ListProjectFeedQuery,
  ): Promise<Paginated<ProjectFeedCard>> {
    await this.assertProjectMember(projectId, actor);
    const [visibleTaskIds, visibleLetterIds] = await Promise.all([
      this.taskChat?.visibleTaskIdsInProject
        ? this.taskChat.visibleTaskIdsInProject(actor, projectId)
        : Promise.resolve([]),
      this.letterChat?.visibleLetterIdsInProject
        ? this.letterChat.visibleLetterIdsInProject(actor, projectId)
        : Promise.resolve([]),
    ]);
    const [confTasks, confLetters] = await Promise.all([
      visibleTaskIds.length > 0 && this.taskChat?.confidentialTaskIds
        ? this.taskChat.confidentialTaskIds(visibleTaskIds)
        : Promise.resolve(new Set<string>()),
      visibleLetterIds.length > 0 && this.letterChat
        ? this.letterChat.textDeniedLetterIds(visibleLetterIds)
        : Promise.resolve(new Set<string>()),
    ]);

    const cursor = query.cursor ? decodeCursor(query.cursor, feedCursorSchema) : undefined;
    const rows = await this.feedRepo.listCandidates({
      projectId,
      userId: actor.id,
      visibleTaskIds,
      visibleLetterIds,
      confidentialTaskIds: [...confTasks],
      confidentialLetterIds: [...confLetters],
      limit: query.limit,
      cursor,
    });
    const hasMore = rows.length > query.limit;
    const descPage = hasMore ? rows.slice(0, query.limit) : rows;
    if (descPage.length === 0) return { items: [], nextCursor: null };

    const { previewsByCard, authorsByCard } = await this.feedRepo.loadPreviewsAndAuthors(descPage);
    const maps = await this.loadCardMetadata(descPage, previewsByCard, authorsByCard);

    const ascPage = [...descPage].reverse();
    const items = ascPage.map((c) =>
      buildProjectFeedCard(c, previewsByCard.get(c.id) ?? [], authorsByCard.get(c.id) ?? [], maps),
    );
    const oldest = ascPage[0];
    return {
      items,
      nextCursor:
        hasMore && oldest ? encodeCursor({ at: oldest.at.toISOString(), id: oldest.id }) : null,
    };
  }

  /** Сводка живых чатов папок проекта (`GET /chat/projects/:projectId/nodes-summary`). */
  async nodesSummary(actor: ProjectSpaceActor, projectId: string): Promise<ProjectNodesSummary> {
    await this.assertProjectMember(projectId, actor);
    const rows = await this.repo.nodesSummary(projectId, actor.id);
    return {
      items: rows.map((r) => ({
        nodeId: r.nodeId,
        conversationId: r.conversationId,
        unread: r.unread,
        lastActivityAt: r.lastActivityAt ? r.lastActivityAt.toISOString() : null,
        messageCount: r.messageCount,
        following: r.following,
      })),
    };
  }

  /** Проверяет видимость проекта и участие в его составе (иначе 404 без оракула). */
  private async assertProjectMember(projectId: string, actor: ProjectSpaceActor): Promise<void> {
    if (!(await this.projects.canView(projectId, actor))) {
      throw DomainException.notFound('Project not found');
    }
    const roster = await this.projects.roster(projectId);
    if (!roster || (roster.managerId !== actor.id && !roster.memberIds.includes(actor.id))) {
      throw DomainException.notFound('Project not found');
    }
  }

  private async hydrateListPreviews(
    rows: readonly ProjectLastPreviewRow[],
  ): Promise<Map<string, ProjectMessengerPreview>> {
    if (rows.length === 0) return new Map();
    const authorIds = [...new Set(rows.map((r) => r.authorId))];
    const taskIds = rows.flatMap((r) => (r.taskId ? [r.taskId] : []));
    const letterIds = rows.flatMap((r) => (r.letterId ? [r.letterId] : []));
    const nodeIds = rows.flatMap((r) => (r.nodeId ? [r.nodeId] : []));
    const [users, tasks, letters, nodes] = await Promise.all([
      this.userProfiles.findRefs(authorIds),
      taskIds.length > 0 && this.taskChat ? this.taskChat.refs(taskIds) : Promise.resolve([]),
      letterIds.length > 0 && this.letterChat
        ? this.letterChat.refs(letterIds)
        : Promise.resolve([]),
      nodeIds.length > 0 && this.projects.nodeRefs
        ? this.projects.nodeRefs(nodeIds)
        : Promise.resolve([]),
    ]);
    const maps = {
      userMap: new Map(users.map((u) => [u.id, u.displayName])),
      taskMap: new Map(tasks.map((t) => [t.id, t.title])),
      letterMap: new Map(letters.map((l) => [l.id, l.subject || l.regNumber || 'Письмо'])),
      nodeMap: new Map(nodes.map((n) => [n.id, n.name])),
    };
    return new Map(rows.map((r) => [r.projectId, buildProjectListPreview(r, maps)]));
  }

  private async loadCardMetadata(
    cards: readonly ProjectFeedCandidateRow[],
    previewsByCard: Map<string, { authorId: string }[]>,
    authorsByCard: Map<string, string[]>,
  ): Promise<FeedCardMetadataMaps> {
    const taskIds = cards.flatMap((c) => (c.taskId ? [c.taskId] : []));
    const letterIds = cards.flatMap((c) => (c.letterId ? [c.letterId] : []));
    const nodeIds = cards.flatMap((c) => (c.nodeId ? [c.nodeId] : []));
    const userIdSet = new Set<string>();
    for (const list of previewsByCard.values()) {
      for (const m of list) userIdSet.add(m.authorId);
    }
    for (const list of authorsByCard.values()) {
      for (const id of list) userIdSet.add(id);
    }

    const [tasks, letters, nodes, users] = await Promise.all([
      taskIds.length > 0 && this.taskChat?.taskFeedMeta
        ? this.taskChat.taskFeedMeta(taskIds)
        : Promise.resolve([]),
      letterIds.length > 0 && this.letterChat?.letterFeedMeta
        ? this.letterChat.letterFeedMeta(letterIds)
        : Promise.resolve([]),
      nodeIds.length > 0 && this.projects.nodeRefs
        ? this.projects.nodeRefs(nodeIds)
        : Promise.resolve([]),
      userIdSet.size > 0 ? this.userProfiles.findRefs([...userIdSet]) : Promise.resolve([]),
    ]);

    return {
      taskMeta: new Map<string, TaskFeedMeta>(tasks.map((t) => [t.id, t])),
      letterMeta: new Map<string, LetterFeedMeta>(letters.map((l) => [l.id, l])),
      nodeRefs: new Map<string, ProjectNodeChatRef>(nodes.map((n) => [n.id, n])),
      userRefs: new Map<string, UserRef>(users.map((u) => [u.id, u])),
    };
  }
}
