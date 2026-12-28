import { Inject, Injectable, Optional } from '@nestjs/common';
import { z } from 'zod';
import {
  Permission,
  type AuthUser,
  type ListProjectsQuery,
  type ProjectDetail,
  type ProjectHistoryEntry,
  type ProjectListItem,
  type ProjectPortfolioCount,
} from '@nodus/contracts';

import { decodeCursor, encodeCursor } from '../../core/pagination/cursor.util.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { AiPrivacyContext } from '../../core/privacy/ai-privacy-context.js';
import { runPaginatedWithLayoutFallback } from '../../core/search/layout-fallback.helper.js';
import {
  FILTER_ACTOR_RESOLVER,
  type FilterActorResolver,
} from '../../core/ports/filter-actor-resolver.port.js';
import { USER_PROFILE_READER, type UserProfileReader } from '../../core/ports/user-profile.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../custom-fields/ports/custom-field-registry.port.js';
import { SAVED_VIEW_READER, type SavedViewReader } from '../views/ports/saved-view-reader.port.js';
import {
  PROJECT_WORKFLOW_BRIDGE,
  type ProjectWorkflowBridge,
} from '../workflows/ports/project-workflow-bridge.port.js';
import { buildProjectTreeWhereSql } from './project-filter-sql.js';
import { ProjectDtoMapper } from './project-dto.mapper.js';
import {
  aggregatePortfolioCounts,
  collectProjectHistoryUserIds,
  mapProjectHistoryEntries,
} from './project-history.mapper.js';
import { ProjectHistoryRepository } from './project-history.repository.js';
import { ProjectParticipantsRepository } from './project-participants.repository.js';
import {
  attachProjectActionFlags,
  ProjectHoldersRepository,
} from './holders/project-holders.repository.js';
import { attachProjectPinFlags, ProjectPinsRepository } from './holders/project-pins.repository.js';
import { ProjectTypesRepository } from './project-types.repository.js';
import { buildProjectListFilter } from './projects-where.helper.js';
import { ProjectsRepository, type ProjectListCursor } from './projects.repository.js';

/** Строгий UTC ISO-формат курсора: год ≠ 0000, дробная часть не длиннее микросекунд PostgreSQL (≤ 6 цифр). */
const CURSOR_ISO_RE = /^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;
const historyCursorSchema = z.object({ seq: z.string().regex(/^\d+$/) });
const nonZeroYearDatetime = z.iso
  .datetime()
  .regex(CURSOR_ISO_RE, { message: 'Invalid cursor timestamp' });
const activityCursorSchema = z.object({
  at: nonZeroYearDatetime,
  id: z.uuid(),
  pinnedAt: nonZeroYearDatetime.nullable().optional(),
});
const offsetCursorSchema = z.object({ offset: z.number().int().min(0).max(100_000) });

/**
 * Журнал и карточка проектов (чтение, #52): вынесено из ProjectsService
 * (лимит ответственности файла). Журнал — видимый срез (открытые +
 * секретные участия; view_secret видит всё) с фильтрами и keyset-курсором.
 */
@Injectable()
export class ProjectsQueryService {
  constructor(
    private readonly repo: ProjectsRepository,
    private readonly participantsRepo: ProjectParticipantsRepository,
    private readonly historyRepo: ProjectHistoryRepository,
    private readonly mapper: ProjectDtoMapper,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    @Optional() private readonly typesRepo?: ProjectTypesRepository,
    @Optional()
    @Inject(PROJECT_WORKFLOW_BRIDGE)
    private readonly workflowBridge?: ProjectWorkflowBridge,
    @Optional() private readonly holdersRepo?: ProjectHoldersRepository,
    @Optional() @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields?: CustomFieldRegistry,
    @Optional() @Inject(SAVED_VIEW_READER) private readonly savedViews?: SavedViewReader,
    @Optional() @Inject(FILTER_ACTOR_RESOLVER) private readonly actorResolver?: FilterActorResolver,
    @Optional() private readonly pinsRepo?: ProjectPinsRepository,
  ) {}

  async list(
    user: AuthUser,
    query: ListProjectsQuery,
  ): Promise<{ items: ProjectListItem[]; nextCursor: string | null }> {
    const myProjectIds = await this.repo.participantProjectIds(user.id);
    const sortBy = query.sortBy ?? 'activity';
    const sortDir =
      query.sortDir ?? (sortBy === 'activity' || sortBy === 'createdAt' ? 'desc' : 'asc');
    const useKeyset = sortBy === 'activity' && sortDir === 'desc';

    let orderedStageIds: string[] | undefined;
    if (sortBy === 'stage' && this.typesRepo && this.workflowBridge) {
      const liveTypes = await this.typesRepo.list(false);
      const refs = liveTypes.map((type) => ({
        id: type.id,
        name: type.name,
        workflowId: type.workflowId,
      }));
      orderedStageIds = this.workflowBridge.orderedStageIdsWithCopies
        ? await this.workflowBridge.orderedStageIdsWithCopies(refs)
        : (await this.workflowBridge.stagesCatalog(refs)).map((stage) => stage.id);
    }

    const requestedStages = query.stageId ? [query.stageId] : query.stageIds;
    const expandedStageIds =
      requestedStages && requestedStages.length > 0 && this.workflowBridge?.expandStageIdsBySource
        ? await this.workflowBridge.expandStageIdsBySource(requestedStages)
        : requestedStages;

    const seeAll = user.permissions.includes(Permission.PROJECT_VIEW_SECRET);
    const mine = new Set(myProjectIds);
    const loadHiddenProjectIds =
      !seeAll && typeof this.repo.secretProjectIds === 'function'
        ? async () => (await this.repo.secretProjectIds()).filter((id) => !mine.has(id))
        : undefined;
    const treeResult =
      query.viewId || query.filterTree
        ? await buildProjectTreeWhereSql(user, query, {
            savedViews: this.savedViews,
            customFields: this.customFields,
            actorResolver: this.actorResolver,
            workflowBridge: this.workflowBridge,
            ...(loadHiddenProjectIds ? { loadHiddenProjectIds } : {}),
          })
        : undefined;
    // Если в `filterTree`/`viewId` есть явное правило по `archived`, не обрезаем архив базовым `archived=exclude` (I2).
    const effectiveQuery =
      treeResult?.hasArchivedRule && query.archived !== 'only'
        ? { ...query, archived: 'all' as const }
        : query;

    // Конструктор фильтра и загрузчик страницы для fallback по раскладке (#1807).
    const makeFilter = (search: string | undefined) => ({
      ...buildProjectListFilter({
        userId: user.id,
        seeAll,
        myProjectIds,
        query: search ? { ...effectiveQuery, search } : { ...effectiveQuery, search: undefined },
        sortBy,
        sortDir,
        orderedStageIds,
        expandedStageIds,
      }),
      ...(this.pinsRepo ? { pinUserId: user.id } : {}),
      ...(treeResult?.sql ? { treeWhereSql: treeResult.sql } : {}),
    });
    const fetchPage = (
      filter: ReturnType<typeof makeFilter>,
      pageCursor: ProjectListCursor | null,
      limit: number,
    ) =>
      this.pinsRepo && typeof this.repo.findPageWithPins === 'function'
        ? this.repo.findPageWithPins(filter, pageCursor, limit)
        : this.repo.findPage(filter, pageCursor, limit).then((pageRows) => ({
            rows: pageRows,
            pinnedAtMap: new Map<string, string>(),
            updatedAtIsoMap: new Map<string, string>(),
          }));

    const cursor: ProjectListCursor | null = query.cursor
      ? useKeyset
        ? { kind: 'activity', ...decodeCursor(query.cursor, activityCursorSchema) }
        : { kind: 'offset', ...decodeCursor(query.cursor, offsetCursorSchema) }
      : null;
    const {
      result: { rows, pinnedAtMap, updatedAtIsoMap },
    } = await runPaginatedWithLayoutFallback(
      query.search,
      Boolean(query.cursor),
      (effectiveSearch) => fetchPage(makeFilter(effectiveSearch || undefined), cursor, query.limit),
      (res) => res.rows.length === 0,
      async (originalQuery) =>
        (await fetchPage(makeFilter(originalQuery), null, 1)).rows.length > 0,
    );
    const page = rows.slice(0, query.limit);
    const pageIds = page.map((row) => row.id);
    const [participants, heldMap] = await Promise.all([
      this.participantsRepo.rowsOfProjects(pageIds),
      this.holdersRepo?.heldProjectsMap(user.id, pageIds) ??
        Promise.resolve(new Map<string, Date>()),
    ]);
    const mapped = await this.mapper.toListItems(
      page.map((row) => ({
        row,
        participants: participants.filter((p) => p.projectId === row.id),
        viewer: user,
      })),
    );
    const items = attachProjectPinFlags(attachProjectActionFlags(mapped, heldMap), pinnedAtMap);
    const last = page[page.length - 1];
    let nextCursor: string | null = null;
    if (rows.length > query.limit && last) {
      if (useKeyset) {
        const lastPinnedAt = pinnedAtMap.get(last.id);
        const lastUpdatedAtIso = updatedAtIsoMap?.get(last.id);
        nextCursor = encodeCursor({
          at: lastUpdatedAtIso ?? last.updatedAt.toISOString(),
          id: last.id,
          ...(this.pinsRepo ? { pinnedAt: lastPinnedAt ?? null } : {}),
        });
      } else {
        const currentOffset = cursor?.kind === 'offset' ? cursor.offset : 0;
        nextCursor = encodeCursor({ offset: currentOffset + page.length });
      }
    }
    return { items, nextCursor };
  }

  async detail(user: AuthUser, id: string): Promise<ProjectDetail> {
    const row = await this.assertVisible(user, id);
    return this.detailOf(user, row);
  }

  /** Счётчики папок журнала (#559): активные/завершённые/архивные проекты видимого среза по портфелям. */
  async portfolioCounts(
    user: AuthUser,
    scope: 'all' | 'mine' = 'all',
  ): Promise<ProjectPortfolioCount[]> {
    const myProjectIds = await this.repo.participantProjectIds(user.id);
    const rows = await this.repo.portfolioCounts({
      participantOf: scope === 'mine' ? user.id : null,
      roleSource: null,
      myProjectIds,
      seeAll: user.permissions.includes(Permission.PROJECT_VIEW_SECRET),
    });
    return aggregatePortfolioCounts(rows);
  }

  /** Карточка по уже проверенной строке (create/update возвращают detail). */
  async detailOf(user: AuthUser, row: { id: string }): Promise<ProjectDetail> {
    const fresh = await this.repo.findById(row.id);
    if (!fresh) throw DomainException.notFound('Project not found');
    const [participants, pinnedMap] = await Promise.all([
      this.participantsRepo.rowsOfProject(row.id),
      this.pinsRepo?.pinnedMapForUser(user.id, [row.id]) ??
        Promise.resolve(new Map<string, Date>()),
    ]);
    const detail = await this.mapper.toDetail({ row: fresh, participants, viewer: user });
    const pinnedAt = pinnedMap.get(row.id);
    return {
      ...detail,
      isPinned: pinnedAt !== undefined,
      pinnedAt: pinnedAt ? pinnedAt.toISOString() : null,
    };
  }

  /** История проекта (вкладка «История»): страница outbox-событий агрегата (I9). */
  async history(
    user: AuthUser,
    id: string,
    cursor: string | null,
    limit: number,
  ): Promise<{ items: ProjectHistoryEntry[]; nextCursor: string | null }> {
    const row = await this.assertVisible(user, id);
    const after = cursor ? BigInt(decodeCursor(cursor, historyCursorSchema).seq) : null;
    const minSeq = await this.historyFloor(user, id, row);
    const rows = await this.historyRepo.findPage(id, after, limit, minSeq);
    const page = rows.slice(0, limit);
    const userIds = collectProjectHistoryUserIds(page);
    const refs = new Map((await this.profiles.findRefs(userIds)).map((ref) => [ref.id, ref]));
    const items = mapProjectHistoryEntries(page, refs);
    const last = page[page.length - 1];
    return {
      items,
      nextCursor: rows.length > limit && last ? encodeCursor({ seq: last.seq.toString() }) : null,
    };
  }

  /**
   * Нижняя граница ленты (#748): для открытого проекта, который ранее был закрытым,
   * события до момента последнего раскрытия видны только обладателям `project.view_secret`
   * и тем, кто входил в состав проекта на момент раскрытия (самовступление `observer/joined`
   * и последующее добавление в открытый проект нижнюю границу не снимают).
   */
  private async historyFloor(
    user: AuthUser,
    id: string,
    row: { visibility: string },
  ): Promise<bigint | null> {
    if (row.visibility !== 'open' || user.permissions.includes(Permission.PROJECT_VIEW_SECRET)) {
      return null;
    }
    const reveal = await this.historyRepo.findLastVisibilityChange(id);
    if (!reveal) return null;
    if (reveal.audience.includes(user.id)) return null;
    if (
      await this.historyRepo.wasRemovedAtReveal(
        id,
        user.id,
        reveal.seq,
        reveal.previousVisibilitySeq,
      )
    ) {
      return null;
    }
    // Для legacy-событий без заполненной аудитории проверяем состав до момента раскрытия
    // (исключая самовступление observer/joined и task-участие, которого в закрытой эпохе не бывает).
    if (reveal.audience.length === 0) {
      const rows = await this.participantsRepo.rowsOfProject(id);
      const hadAccessBeforeReveal = rows.some(
        (participant) =>
          participant.userId === user.id &&
          participant.source !== 'task' &&
          !(participant.source === 'observer' && participant.observerKind === 'joined') &&
          participant.createdAt.getTime() < reveal.createdAt.getTime(),
      );
      if (hadAccessBeforeReveal) return null;
    }
    return reveal.seq;
  }

  /** Видимость карточки: секретный — участие или view_secret (404 без оракула). */
  private async assertVisible(user: AuthUser, id: string) {
    const row = await this.repo.findById(id);
    if (!row) throw DomainException.notFound('Project not found');
    if (AiPrivacyContext.shouldExcludeConfidential() && row.visibility !== 'open') {
      throw DomainException.notFound('Project not found');
    }
    if (row.visibility === 'secret') {
      const mine = await this.participantsRepo.hasRow(id, user.id);
      if (!mine && !user.permissions.includes(Permission.PROJECT_VIEW_SECRET)) {
        throw DomainException.notFound('Project not found');
      }
    }
    return row;
  }
}
