import { Inject, Injectable, Optional } from '@nestjs/common';
import { z } from 'zod';
import {
  NO_PROJECT_SPACE_ID,
  type ConversationListItem,
  type ListProjectConversationsQuery,
  type ListProjectFeedQuery,
  type Paginated,
  type ProjectFeedCard,
  type ProjectSpaceSummary,
  type UserRef,
} from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { decodeCursor, encodeCursor } from '../../../core/pagination/cursor.util.js';
import { runPaginatedWithLayoutFallback } from '../../../core/search/layout-fallback.helper.js';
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
  PROJECT_READER,
  type ProjectChatReader,
  type ProjectReader,
} from '../../projects/ports/project-reader.port.js';
import {
  TASK_CHAT_READER,
  type TaskChatReader,
  type TaskFeedMeta,
} from '../../tasks/ports/task-chat-reader.port.js';
import { ConversationItemMapper } from '../conversations/conversation-item.mapper.js';
import { ConversationsRepository } from '../conversations/conversations.repository.js';
import {
  activeProjectRosterIds,
  isActiveProjectRosterMember,
} from '../conversations/roster-active.helper.js';
import { ProjectFeedRepository } from './project-feed.repository.js';
import { ProjectSpaceEntitiesRepository } from './project-space-entities.repository.js';
import { buildProjectFeedCard } from './project-space.mappers.js';

const offsetCursorSchema = z.object({ offset: z.number().int().min(0).max(100_000) });
const feedCursorSchema = z.object({ at: z.iso.datetime(), id: z.uuid() });
const SEARCH_ENTITY_LIMIT = 200;

/** Актор-пользователь запросов пространства проекта. */
export interface SpaceEntitiesActor {
  id: string;
  permissions: readonly string[];
}

/**
 * Сервис сущностных вкладок пространства проекта и виртуального «Без проекта» (#1510):
 * - `GET /chat/projects/:projectId/space-summary`;
 * - `GET /chat/projects/:projectId/conversations` (вкладки «Задачи» и «Письма»);
 * - «Лента» виртуального пространства `no-project` с маскировкой секретных проектов.
 */
@Injectable()
export class ProjectSpaceEntitiesService {
  constructor(
    private readonly entitiesRepo: ProjectSpaceEntitiesRepository,
    private readonly feedRepo: ProjectFeedRepository,
    private readonly conversations: ConversationsRepository,
    private readonly itemMapper: ConversationItemMapper,
    @Inject(PROJECT_CHAT_READER) private readonly projects: ProjectChatReader,
    @Inject(USER_PROFILE_READER) private readonly userProfiles: UserProfileReader,
    @Optional() @Inject(PROJECT_READER) private readonly projectReader?: ProjectReader,
    @Optional() @Inject(TASK_CHAT_READER) private readonly taskChat?: TaskChatReader,
    @Optional() @Inject(LETTER_CHAT_READER) private readonly letterChat?: LetterChatReader,
  ) {}

  /** Сводка счётчиков вкладок «Задачи»/«Письма», числа участников и `pinned`/`muted`. */
  async spaceSummary(actor: SpaceEntitiesActor, projectId: string): Promise<ProjectSpaceSummary> {
    if (projectId === NO_PROJECT_SPACE_ID) {
      const [states, hiddenTaskProjectIds] = await Promise.all([
        this.projects.userProjectStates?.(actor.id) ?? Promise.resolve([]),
        this.resolveHiddenTaskProjectIds(actor),
      ]);
      const summary = await this.entitiesRepo.spaceSummary(
        actor.id,
        null,
        states.map((s) => s.id),
        hiddenTaskProjectIds,
      );
      return { ...summary, membersCount: 0, pinned: false, muted: false };
    }
    const roster = await this.assertProjectMember(projectId, actor);
    const summary = await this.entitiesRepo.spaceSummary(actor.id, projectId, []);
    const uniqueMembers = activeProjectRosterIds(roster);
    return { ...summary, membersCount: uniqueMembers.length };
  }

  /** Список задач или писем внутри проекта либо виртуального «Без проекта». */
  async listConversations(
    actor: SpaceEntitiesActor,
    projectId: string,
    query: ListProjectConversationsQuery,
  ): Promise<Paginated<ConversationListItem>> {
    let targetProjectId: string | null = null;
    let memberProjectIds: string[] = [];
    let hiddenTaskProjectIds: readonly string[] | null = [];
    if (projectId === NO_PROJECT_SPACE_ID) {
      const [states, hidden] = await Promise.all([
        this.projects.userProjectStates?.(actor.id) ?? Promise.resolve([]),
        this.resolveHiddenTaskProjectIds(actor),
      ]);
      memberProjectIds = states.map((s) => s.id);
      hiddenTaskProjectIds = hidden;
    } else {
      await this.assertProjectMember(projectId, actor);
      targetProjectId = projectId;
    }

    const offset = query.cursor ? decodeCursor(query.cursor, offsetCursorSchema).offset : 0;
    // Загружает строки сущностей (задачи/письма) для заданной поисковой фразы и окна пагинации (#1807).
    const fetchRows = async (
      effectiveSearch: string,
      pageOpts: { offset: number; limit: number },
    ) => {
      const searchIds = effectiveSearch
        ? query.kind === 'task'
          ? ((await this.taskChat?.searchIds(effectiveSearch, SEARCH_ENTITY_LIMIT)) ?? [])
          : ((await this.letterChat?.searchIds(effectiveSearch, SEARCH_ENTITY_LIMIT)) ?? [])
        : undefined;
      return this.entitiesRepo.listEntityConversations({
        userId: actor.id,
        projectId: targetProjectId,
        memberProjectIds,
        hiddenTaskProjectIds,
        kind: query.kind,
        searchIds,
        includeClosed: query.includeClosed,
        unreadOnly: query.unreadOnly,
        offset: pageOpts.offset,
        limit: pageOpts.limit,
      });
    };

    const { result: rows } = await runPaginatedWithLayoutFallback(
      query.search,
      Boolean(query.cursor),
      (effectiveSearch) => fetchRows(effectiveSearch, { offset, limit: query.limit }),
      (r) => r.length === 0,
      (originalSearch) =>
        fetchRows(originalSearch, { offset: 0, limit: 1 }).then((r) => r.length > 0),
    );
    const hasMore = rows.length > query.limit;
    const page = hasMore ? rows.slice(0, query.limit) : rows;
    if (page.length === 0) return { items: [], nextCursor: null };

    const members = await this.conversations.listMembers(page.map((r) => r.id));
    const userIds = [...new Set(members.map((m) => m.userId))];
    const refs = new Map<string, UserRef>();
    for (const ref of await this.userProfiles.findRefs(userIds)) refs.set(ref.id, ref);
    const items = await this.itemMapper.toItems(page, {
      viewerId: actor.id,
      viewerPermissions: actor.permissions,
      members,
      refs,
    });

    // В «Без проекта» fail-closed скрываем ссылку на секретные/невидимые проекты.
    if (projectId === NO_PROJECT_SPACE_ID) {
      if (!this.projectReader) {
        for (const item of items) item.project = null;
      } else {
        const refIds = [...new Set(items.flatMap((i) => (i.project ? [i.project.id] : [])))];
        if (refIds.length > 0) {
          const visibleRefs = await this.projectReader.refsFor(actor, refIds);
          const visibleSet = new Set(visibleRefs.map((r) => r.id));
          for (const item of items) {
            if (item.project && !visibleSet.has(item.project.id)) item.project = null;
          }
        }
      }
    }

    return {
      items,
      nextCursor: hasMore ? encodeCursor({ offset: offset + query.limit }) : null,
    };
  }

  /** Хронологическая «Лента» виртуального пространства «Без проекта» (ASC). */
  async noProjectFeed(
    actor: SpaceEntitiesActor,
    query: ListProjectFeedQuery,
  ): Promise<Paginated<ProjectFeedCard>> {
    const [states, hiddenTaskProjectIds] = await Promise.all([
      this.projects.userProjectStates?.(actor.id) ?? Promise.resolve([]),
      this.resolveHiddenTaskProjectIds(actor),
    ]);
    const memberProjectIds = states.map((s) => s.id);
    const cursor = query.cursor ? decodeCursor(query.cursor, feedCursorSchema) : undefined;
    const rows = await this.entitiesRepo.listNoProjectFeedCandidates({
      userId: actor.id,
      memberProjectIds,
      hiddenTaskProjectIds,
      limit: query.limit,
      cursor,
    });
    const hasMore = rows.length > query.limit;
    const descPage = hasMore ? rows.slice(0, query.limit) : rows;
    if (descPage.length === 0) return { items: [], nextCursor: null };

    const { previewsByCard, authorsByCard } = await this.feedRepo.loadPreviewsAndAuthors(descPage);
    const taskIds = descPage.flatMap((c) => (c.taskId ? [c.taskId] : []));
    const letterIds = descPage.flatMap((c) => (c.letterId ? [c.letterId] : []));
    const externalProjectIds = [
      ...new Set(descPage.flatMap((c) => (c.projectId ? [c.projectId] : []))),
    ];
    const userIdSet = new Set<string>();
    for (const list of previewsByCard.values()) {
      for (const m of list) userIdSet.add(m.authorId);
    }
    for (const list of authorsByCard.values()) {
      for (const id of list) userIdSet.add(id);
    }

    const [tasks, letters, users, visibleProjects] = await Promise.all([
      taskIds.length > 0 && this.taskChat?.taskFeedMeta
        ? this.taskChat.taskFeedMeta(taskIds)
        : Promise.resolve([]),
      letterIds.length > 0 && this.letterChat?.letterFeedMeta
        ? this.letterChat.letterFeedMeta(letterIds)
        : Promise.resolve([]),
      userIdSet.size > 0 ? this.userProfiles.findRefs([...userIdSet]) : Promise.resolve([]),
      externalProjectIds.length > 0 && this.projectReader
        ? this.projectReader.refsFor(actor, externalProjectIds)
        : Promise.resolve([]),
    ]);
    const maps = {
      taskMeta: new Map<string, TaskFeedMeta>(tasks.map((t) => [t.id, t])),
      letterMeta: new Map<string, LetterFeedMeta>(letters.map((l) => [l.id, l])),
      nodeRefs: new Map(),
      userRefs: new Map<string, UserRef>(users.map((u) => [u.id, u])),
    };
    const projectLabelById = new Map(
      visibleProjects.map((p) => [p.id, p.code ? `${p.code} · ${p.name}` : p.name]),
    );

    const ascPage = [...descPage].reverse();
    const items: ProjectFeedCard[] = ascPage.map((c) => ({
      ...buildProjectFeedCard(
        c,
        previewsByCard.get(c.id) ?? [],
        authorsByCard.get(c.id) ?? [],
        maps,
      ),
      ...(c.projectId && projectLabelById.has(c.projectId)
        ? { projectLabel: projectLabelById.get(c.projectId)! }
        : {}),
    }));
    const oldest = ascPage[0];
    return {
      items,
      nextCursor:
        hasMore && oldest ? encodeCursor({ at: oldest.at.toISOString(), id: oldest.id }) : null,
    };
  }

  /** Возвращает скрытые секретные проекты актора или `null` (fail-closed) при отсутствии `PROJECT_READER`. */
  private async resolveHiddenTaskProjectIds(actor: SpaceEntitiesActor): Promise<string[] | null> {
    if (!this.projectReader?.viewScopeFor) return null;
    const scope = await this.projectReader.viewScopeFor(actor);
    return scope.hiddenProjectIds;
  }

  /** Проверяет доступ и членство в проекте (404 без оракула, I8). */
  private async assertProjectMember(
    projectId: string,
    actor: SpaceEntitiesActor,
  ): Promise<{ managerId: string; managerActive?: boolean; memberIds: string[] }> {
    if (!(await this.projects.canView(projectId, actor))) {
      throw DomainException.notFound('Project not found');
    }
    const roster = await this.projects.roster(projectId);
    if (!roster || !isActiveProjectRosterMember(roster, actor.id)) {
      throw DomainException.notFound('Project not found');
    }
    return roster;
  }
}
