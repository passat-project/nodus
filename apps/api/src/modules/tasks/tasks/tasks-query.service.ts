/* eslint-disable nodus-internal/max-lines-warn -- единый CQRS-сервис чтений задач: списки, канбан, деталь, ветка и стадии (#438, #2028) */
import { Inject, Injectable, Optional } from '@nestjs/common';
import { z } from 'zod';
import type {
  AuthUser,
  ListTasksQuery,
  Paginated,
  TaskBranch,
  TaskDetail,
  TaskListItem,
  TaskStagesQuery,
  TaskStageWithCount,
  ProjectRef,
} from '@nodus/contracts';

import { SignedUrlService } from '../../../core/crypto/signed-url.service.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { runPaginatedWithLayoutFallback } from '../../../core/search/layout-fallback.helper.js';
import {
  FILE_OBJECT_READER,
  type FileObjectReader,
} from '../../../core/ports/file-object-reader.port.js';
import {
  FILTER_ACTOR_RESOLVER,
  type FilterActorResolver,
} from '../../../core/ports/filter-actor-resolver.port.js';
import { decodeCursor, encodeCursor } from '../../../core/pagination/cursor.util.js';
import { TaskProjectRights } from '../access/task-project-rights.js';
import { ViewerResolver, visibleTasksWhere, type Viewer } from '../access/task-visibility.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { NODE_REF_READER, type NodeRefReader } from '../../projects/ports/node-ref-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import { TaskDtoMapper } from './task-dto.mapper.js';
import { buildTaskBranch } from './task-branch.js';
import { withFormulaState } from './task-formula-state.js';
import { assembleTaskDetail, buildTaskStagesSqlWhere } from './task-query-detail.helper.js';
import { stagesCatalog } from './task-stages-catalog.js';
import { taskModeWhere, taskStagesWhere } from './task-mode-where.js';
import { TasksQueryRepository, type TaskOrder } from './tasks-query.repository.js';
import { TasksExtRepository } from './tasks-ext.repository.js';
import { TasksRepository } from './tasks.repository.js';
import { CHAT_MESSAGE_ACCESS, type ChatMessageAccess } from '../../chat/message-access.port.js';
import {
  REGISTRY_READER,
  type RegistryReader,
} from '../../registries/ports/registry-reader.port.js';
import {
  SAVED_VIEW_READER,
  type SavedViewReader,
} from '../../views/ports/saved-view-reader.port.js';
import { RelationsRepository } from '../activity/relations.repository.js';
import { ResultsRepository } from '../activity/results.repository.js';
import { TaskAttachmentsRepository } from '../attachments/task-attachments.repository.js';
import { WORKFLOW_PRESS, type WorkflowPress } from '../../workflows/press/workflow-press.port.js';
import { TaskPrimaryActionService } from '../holders/task-primary-action.service.js';

const keyCursor = z.object({ o: z.string(), id: z.uuid() });
const activityCursor = z.object({ u: z.iso.datetime(), id: z.uuid() });
const numberCursor = z.object({ n: z.number().int() });
/** Потолок подзадач в карточке (ранние — первыми, порядок номеров). */
const SUBTASKS_LIMIT = 200;

/**
 * Чтения задач (CQRS-лайт): списки-фиды обеих осей, деталь, ветка, каталоги
 * стадий со счётчиками. Всё — через ЕДИНУЮ функцию видимости.
 */
@Injectable()
export class TasksQueryService {
  constructor(
    private readonly repo: TasksRepository,
    private readonly reads: TasksQueryRepository,
    private readonly results: ResultsRepository,
    private readonly viewers: ViewerResolver,
    private readonly mapper: TaskDtoMapper,
    @Inject(PROCESS_CATALOG_READER) private readonly catalog: ProcessCatalogReader,
    @Inject(CHAT_MESSAGE_ACCESS) private readonly messages: ChatMessageAccess,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields: CustomFieldRegistry,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Inject(FORMULA_CELLS) private readonly formulas: FormulaCells,
    @Inject(WORKFLOW_PRESS) private readonly press: WorkflowPress,
    private readonly txRunner: TransactionRunner,
    @Optional() private readonly primaryActions?: TaskPrimaryActionService,
    @Optional() private readonly relations?: RelationsRepository,
    @Optional() @Inject(REGISTRY_READER) private readonly registries?: RegistryReader,
    @Optional() @Inject(SAVED_VIEW_READER) private readonly savedViews?: SavedViewReader,
    @Optional() @Inject(NODE_REF_READER) private readonly nodeRefs?: NodeRefReader,
    @Optional() private readonly projectRights?: TaskProjectRights,
    @Optional() private readonly extRepo?: TasksExtRepository,
    @Optional() @Inject(FILTER_ACTOR_RESOLVER) private readonly actorResolver?: FilterActorResolver,
    @Optional() private readonly attachments?: TaskAttachmentsRepository,
    @Optional() @Inject(FILE_OBJECT_READER) private readonly fileReader?: FileObjectReader,
    @Optional() private readonly signedUrls?: SignedUrlService,
  ) {}

  viewer(
    user: Pick<AuthUser, 'id' | 'permissions'>,
    opts?: { freshProjects?: boolean },
  ): Promise<Viewer> {
    return this.viewers.resolve(user, opts);
  }

  /** Ссылки проектов задач для смотрящего (#1794): видимые проекты с шифром,
   *  недоступные закрытые — некликабельная ссылка с замком (`accessible: false`). */
  private async projectsRefsFor(
    user: Pick<AuthUser, 'id' | 'permissions'>,
    rows: readonly { projectId: string | null }[],
  ): Promise<Map<string, ProjectRef>> {
    const ids = [
      ...new Set(rows.map((r) => r.projectId).filter((id): id is string => Boolean(id))),
    ];
    if (ids.length === 0) return new Map();
    const refs = this.projects.taskProjectRefsFor
      ? await this.projects.taskProjectRefsFor(user, ids)
      : await this.projects.refsFor(user, ids);
    return new Map(refs.map((ref) => [ref.id, ref]));
  }

  /** Задача, видимая пользователю, или 404 (чужое = «не найдено», без утечки; поддерживает `tx` и предвычисленный `viewer`). */
  async visibleRow(
    user: Pick<AuthUser, 'id' | 'permissions'>,
    id: string,
    tx?: TransactionClient,
    preResolvedViewer?: Viewer,
  ) {
    const viewer = preResolvedViewer ?? (await this.viewer(user));
    const row = await this.repo.findOne(
      { AND: [{ id }, visibleTasksWhere(viewer, 'all')] },
      user.id,
      tx,
    );
    if (!row) throw DomainException.notFound('Task not found');
    return row;
  }

  /** Подмножество `parentIds`, видимых пользователю (#1901). */
  async visibleParentIdsFor(
    user: Pick<AuthUser, 'id' | 'permissions'>,
    parentIds: readonly string[],
    preResolvedViewer?: Viewer,
  ): Promise<ReadonlySet<string> | undefined> {
    if (parentIds.length === 0 || typeof this.reads.visibleTaskIds !== 'function') return undefined;
    const viewer = preResolvedViewer ?? (await this.viewer(user));
    return this.reads.visibleTaskIds(parentIds, visibleTasksWhere(viewer, 'all'));
  }

  /** id поддерева задачи (сам корень + живые потомки) — прокси репозитория. */
  subtreeIds(id: string): Promise<string[]> {
    return this.reads.subtreeIds(id);
  }

  /** Видимые пользователю id из набора — ОДНИМ запросом (#632, Р7; поддерживает `tx` и предвычисленный `viewer`). */
  async visibleIdsAmong(
    user: Pick<AuthUser, 'id' | 'permissions'>,
    ids: readonly string[],
    tx?: TransactionClient,
    preResolvedViewer?: Viewer,
  ): Promise<string[]> {
    if (ids.length === 0) return [];
    const viewer = preResolvedViewer ?? (await this.viewer(user));
    return this.reads.visibleIdsAmong([...ids], visibleTasksWhere(viewer, 'all'), tx);
  }

  /** Видимые ссылки `{ id, number, title }` для безопасного обогащения «Истории» задачи (#1965). */
  async visibleTaskRefs(
    user: Pick<AuthUser, 'id' | 'permissions'>,
    ids: readonly string[],
  ): Promise<Map<string, { id: string; number: number; title: string }>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0 || typeof this.reads.visibleRefsAmong !== 'function') return new Map();
    const viewer = await this.viewer(user);
    const rows = await this.reads.visibleRefsAmong(unique, visibleTasksWhere(viewer, 'all'));
    return new Map(rows.map((r) => [r.id, r]));
  }

  /** Уникальные `projectId` живого поддерева (для предблокировки проектов до `lockTree`, #1965). */
  subtreeProjectIds(rootId: string): Promise<string[]> {
    return typeof this.reads.subtreeProjectIds === 'function'
      ? this.reads.subtreeProjectIds(rootId)
      : Promise.resolve([]);
  }

  async list(user: AuthUser, q: ListTasksQuery): Promise<Paginated<TaskListItem>> {
    const [viewer, unreadTaskIds] = await Promise.all([
      this.viewer(user),
      q.mode === 'my_unread' && this.messages.unreadTaskIds
        ? this.messages.unreadTaskIds(user.id)
        : Promise.resolve(undefined),
    ]);
    const me = user.id;
    const order = this.order(q);
    const now = new Date();
    const modeWhere = taskModeWhere(viewer, me, q, now, unreadTaskIds);
    if (q.role === 'decider') modeWhere.push({ id: { in: [...(viewer.deciderTaskIds ?? [])] } });
    if (q.parentId && typeof this.reads.isVisible === 'function') {
      const parentVisible = await this.reads.isVisible(
        q.parentId,
        visibleTasksWhere(viewer, 'all'),
      );
      if (!parentVisible) return { items: [], nextCursor: null };
    }
    // Фильтр по наличию подзадач учитывает видимость дочерних задач (без оракула скрытых, #1855).
    if (q.hasSubtasks === true) {
      modeWhere.push({ children: { some: visibleTasksWhere(viewer, 'all') } });
    } else if (q.hasSubtasks === false) {
      modeWhere.push({ children: { none: visibleTasksWhere(viewer, 'all') } });
    }
    // Выборка страницы задач с опциональной строкой поиска для fallback по раскладке (#1807).
    const baseOrder = this.order({ ...q, cursor: undefined });
    const fetchTasksPage = (search: string | undefined, rowOrder: TaskOrder, limit: number) =>
      this.reads.list(
        {
          AND: [
            ...modeWhere,
            ...this.reads.feedFilters(
              search ? { ...q, search } : { ...q, search: undefined },
              me,
              now,
              viewer.hiddenProjectIds,
            ),
          ],
        },
        rowOrder,
        limit,
        me,
      );
    const {
      result: { rows, sortKeys },
    } = await runPaginatedWithLayoutFallback(
      q.search,
      Boolean(q.cursor),
      (effectiveSearch) => fetchTasksPage(effectiveSearch || undefined, order, q.limit),
      (res) => res.rows.length === 0,
      async (originalQuery) => (await fetchTasksPage(originalQuery, baseOrder, 1)).rows.length > 0,
    );
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    let nextCursor: string | null = null;
    if (rows.length > q.limit && last) {
      nextCursor =
        order.kind === 'number'
          ? encodeCursor({ n: last.number })
          : order.kind === 'activity'
            ? encodeCursor({ u: sortKeys.get(last.id)!, id: last.id })
            : encodeCursor({ o: sortKeys.get(last.id)!, id: last.id });
    }
    const parentIds = page.map((r) => r.parentId).filter((pid): pid is string => pid !== null);
    const visibleParentIds = await this.visibleParentIdsFor(user, parentIds, viewer);
    const baseItems = await this.mapper.toListItems(page, undefined, user, visibleParentIds);
    let items = await withFormulaState(this.formulas, baseItems, {
      registry: this.customFields,
      actor: user,
    });
    if (q.includePrimaryAction && this.primaryActions) {
      items = await this.primaryActions.attach(user, items);
    }
    return { items, nextCursor };
  }

  private order(q: ListTasksQuery): TaskOrder {
    if (q.stageId || (q.stageIds && q.stageIds.length > 0)) {
      if (q.mode !== undefined) {
        return {
          kind: 'activity',
          after: q.cursor ? decodeCursor(q.cursor, activityCursor) : undefined,
        };
      }
      return { kind: 'stage', after: q.cursor ? decodeCursor(q.cursor, keyCursor) : undefined };
    }
    return { kind: 'number', after: q.cursor ? decodeCursor(q.cursor, numberCursor) : undefined };
  }

  /** Карточка задачи со всеми блоками, цепочкой, замками и раундом сбора. */
  async detail(user: AuthUser, id: string): Promise<TaskDetail> {
    const row = await this.visibleRow(user, id);
    const viewer = await this.viewer(user);
    return assembleTaskDetail(user, viewer, row, SUBTASKS_LIMIT, {
      reads: this.reads,
      results: this.results,
      mapper: this.mapper,
      catalog: this.catalog,
      messages: this.messages,
      customFields: this.customFields,
      formulas: this.formulas,
      press: this.press,
      relations: this.relations,
      registries: this.registries,
      savedViews: this.savedViews,
      nodeRefs: this.nodeRefs,
      projectRights: this.projectRights,
      projects: this.projects,
      attachments: this.attachments,
      fileReader: this.fileReader,
      signedUrls: this.signedUrls,
      projectsRefsFor: (u, rows) => this.projectsRefsFor(u, rows),
    });
  }

  /** Ветка от корневого предка; невидимые узлы маскируются (#343). */
  async branch(user: AuthUser, id: string): Promise<TaskBranch> {
    await this.visibleRow(user, id);
    const viewer = await this.viewer(user);
    return buildTaskBranch(id, viewer, this.reads, this.catalog);
  }

  /** Каталог стадий со счётчиками (#378, #438, #1511, #1319, #2028). */
  async stages(user: AuthUser, q: TaskStagesQuery): Promise<TaskStageWithCount[]> {
    const [viewer, unreadTaskIds] = await Promise.all([
      this.viewer(user),
      q.mode === 'my_unread' && this.messages.unreadTaskIds
        ? this.messages.unreadTaskIds(user.id)
        : Promise.resolve(undefined),
    ]);
    const now = new Date();
    if ((q.filterTree || q.viewId) && this.extRepo) {
      const sqlWhere = await buildTaskStagesSqlWhere(
        user,
        viewer,
        q,
        now,
        {
          customFields: this.customFields,
          catalog: this.catalog,
          savedViews: this.savedViews,
          actorResolver: this.actorResolver,
        },
        unreadTaskIds,
      );
      return stagesCatalog(
        this.catalog,
        () => this.extRepo!.stageCountsSql(sqlWhere, now),
        q.typeId,
        user.id,
      );
    }
    const where = taskStagesWhere(viewer, user.id, q, now, unreadTaskIds);
    return stagesCatalog(this.catalog, () => this.reads.stageCounts(where, now), q.typeId, user.id);
  }
}
