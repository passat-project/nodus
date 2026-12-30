/* eslint-disable nodus-internal/max-lines-warn -- расширенный SQL-список задач с фильтрами, группами, итогами и режимами my_unread/my_overdue (#435, #2028) */
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  extractActorTokens,
  type AuthUser,
  type FilterGroup,
  type ListFilter,
  type ListGroupBucket,
  type ListResult,
  type ListTasksQuery,
  type ListTotalValue,
  type TaskListItem,
  toListQueryExt,
} from '@nodus/contracts';

import { filterTreeSql } from '../../../core/lists/filter-tree-sql.js';
import { runExtPageWithLayoutFallback } from '../../../core/search/layout-fallback.helper.js';
import {
  EMPTY_RESOLVED_ACTORS,
  FILTER_ACTOR_RESOLVER,
  type FilterActorResolver,
} from '../../../core/ports/filter-actor-resolver.port.js';
import { encodeCursor } from '../../../core/pagination/cursor.util.js';
import {
  assertListField,
  buildStageFlagIndex,
  filterSql,
  type ListSqlContext,
} from '../../../core/lists/list-ext-sql.js';
import { Prisma } from '../../../generated/prisma/client.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import {
  type Viewer,
  ViewerResolver,
  visibleTasksSql,
  visibleTasksWhere,
} from '../access/task-visibility.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import {
  SAVED_VIEW_READER,
  type SavedViewReader,
} from '../../views/ports/saved-view-reader.port.js';
import { TaskDtoMapper } from './task-dto.mapper.js';
import { taskFilterSqlSpec } from './task-filter-sql.js';
import { withFormulaState } from './task-formula-state.js';
import type { TaskListRow } from './task-row.js';
import {
  buildMyOverdueTasksSql,
  normalizeTaskTotalValue,
  resolveTaskExtOrderAndCursor,
} from './tasks-ext-sql.helper.js';
import { TasksExtRepository, taskListSqlContext } from './tasks-ext.repository.js';
import { CHAT_MESSAGE_ACCESS, type ChatMessageAccess } from '../../chat/message-access.port.js';
import { TaskPrimaryActionService } from '../holders/task-primary-action.service.js';

/**
 * Список задач с расширением (#435): фильтр — предикаты общей выборки #635,
 * сортировка по любой колонке (включая атрибуты JSONB), группы и итоги по
 * всей видимой выборке. Видимость ОДНА — SQL-эквивалент visibleTasksWhere
 * (visibleTasksSql); рамка проекта (projectId запроса) не снимается.
 */
@Injectable()
export class TasksExtService {
  constructor(
    private readonly repo: TasksExtRepository,
    private readonly viewers: ViewerResolver,
    private readonly mapper: TaskDtoMapper,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields: CustomFieldRegistry,
    @Inject(PROCESS_CATALOG_READER) private readonly catalog: ProcessCatalogReader,
    @Inject(FORMULA_CELLS) private readonly formulas: FormulaCells,
    @Optional() private readonly primaryActions?: TaskPrimaryActionService,
    @Optional() @Inject(SAVED_VIEW_READER) private readonly savedViews?: SavedViewReader,
    @Optional() @Inject(FILTER_ACTOR_RESOLVER) private readonly actorResolver?: FilterActorResolver,
    @Optional() @Inject(CHAT_MESSAGE_ACCESS) private readonly chatAccess?: ChatMessageAccess,
  ) {}

  async list(user: AuthUser, q: ListTasksQuery): Promise<ListResult<TaskListItem>> {
    const ext = toListQueryExt(q);
    const [viewer, unreadTaskIds] = await Promise.all([
      this.viewers.resolve(user),
      q.mode === 'my_unread' && this.chatAccess?.unreadTaskIds
        ? this.chatAccess.unreadTaskIds(user.id)
        : Promise.resolve([]),
    ]);
    const [defs, stageFlags] = await Promise.all([
      this.customFields.definitions(),
      this.catalog.liveStageFlags('task'),
    ]);
    const ctx = taskListSqlContext(new Map(defs.map((d) => [d.id, d])), viewer.hiddenProjectIds);
    this.assertFields(ext, ctx);

    const stages = buildStageFlagIndex(stageFlags);
    // Режим экрана (#438, #1511, #2028): my_actions = task_action_holders ∩ все видимые;
    // my_unread = 1:1 с counters.unreadMessages (видимые незакрытые задачи с непрочитанными);
    // my_overdue = 1:1 с counters.overdue (просрочка без наблюдателей и чужих задач);
    // all_mine без узкой роли включает также видимые задачи, где я держатель шага.
    const isMyActions = q.mode === 'my_actions';
    const isMyUnread = q.mode === 'my_unread';
    const isMyOverdue = q.mode === 'my_overdue';
    const includeActionHoldersInMine = q.mode === 'all_mine' && !q.role;
    const scope: 'mine' | 'all' =
      isMyActions || isMyUnread || isMyOverdue || q.mode === 'all' || q.role === 'decider'
        ? 'all'
        : q.mode === 'all_mine'
          ? 'mine'
          : q.scope;
    const whereParts: Prisma.Sql[] = [
      includeActionHoldersInMine
        ? Prisma.sql`((${visibleTasksSql(viewer, 'mine')}) OR ((${visibleTasksSql(viewer, 'all')}) AND EXISTS (
            SELECT 1 FROM task_action_holders h
            WHERE h.task_id = t.id AND h.user_id = ${user.id}::uuid
          )))`
        : visibleTasksSql(viewer, scope),
    ];
    if (isMyActions) {
      whereParts.push(
        Prisma.sql`EXISTS (
          SELECT 1 FROM task_action_holders h
          WHERE h.task_id = t.id AND h.user_id = ${user.id}::uuid
        )`,
      );
    }
    if (isMyUnread) {
      whereParts.push(
        unreadTaskIds.length === 0
          ? Prisma.sql`FALSE`
          : Prisma.sql`(t.system_state <> 'closed' AND t.id = ANY(${[...unreadTaskIds]}::uuid[]))`,
      );
    }
    const now = new Date();
    if (isMyOverdue) {
      whereParts.push(buildMyOverdueTasksSql(user.id, now));
    }
    if (q.role === 'decider') {
      const deciderIds = viewer.deciderTaskIds ?? [];
      if (deciderIds.length === 0) {
        // Пустой набор решающих не должен превращаться в «все видимые задачи».
        whereParts.push(Prisma.sql`FALSE`);
      } else {
        const ids = Prisma.join(
          deciderIds.map((id) => Prisma.sql`${id}::uuid`),
          ', ',
        );
        whereParts.push(Prisma.sql`(t.id IN (${ids}))`);
      }
    }
    if (q.parentId && typeof this.repo.visibleTaskIds === 'function') {
      const visibleParents = await this.repo.visibleTaskIds(
        [q.parentId],
        visibleTasksWhere(viewer, 'all'),
      );
      if (!visibleParents.has(q.parentId)) whereParts.push(Prisma.sql`FALSE`);
    }
    // Коррелированный EXISTS / NOT EXISTS по индексу `tasks_parent_id_idx` с алиасом `c`
    // (1:1 паритет с Prisma `TasksQueryService` без оракула скрытых/конфиденциальных, #1855).
    if (q.hasSubtasks === true) {
      whereParts.push(
        Prisma.sql`EXISTS (SELECT 1 FROM tasks c WHERE c.parent_id = t.id AND (${visibleTasksSql(viewer, 'all', 'c')}))`,
      );
    } else if (q.hasSubtasks === false) {
      whereParts.push(
        Prisma.sql`NOT EXISTS (SELECT 1 FROM tasks c WHERE c.parent_id = t.id AND (${visibleTasksSql(viewer, 'all', 'c')}))`,
      );
    }
    const afterFeedParts: Prisma.Sql[] = [];
    if (ext.filter.length > 0) afterFeedParts.push(filterSql(ext.filter, ctx, stages));
    if (q.viewId || q.filterTree) {
      const viewTree: FilterGroup | null =
        q.viewId && this.savedViews
          ? await this.savedViews.resolveFilterTree(q.viewId, 'task', user, {
              ...(q.projectId ? { projectId: q.projectId } : {}),
            })
          : null;
      const tokens = extractActorTokens([viewTree, q.filterTree]);
      const resolvedActors =
        tokens.length > 0 && this.actorResolver
          ? await this.actorResolver.resolveTokens(user, tokens)
          : EMPTY_RESOLVED_ACTORS;
      const filterSpec = taskFilterSqlSpec(ctx.defs, stages, viewer.hiddenProjectIds);
      if (viewTree) {
        afterFeedParts.push(
          filterTreeSql(viewTree, filterSpec, resolvedActors, now, {
            tolerateUnknownCustomFields: true,
          }),
        );
      }
      if (q.filterTree) {
        afterFeedParts.push(
          filterTreeSql(q.filterTree, filterSpec, resolvedActors, now, {
            tolerateUnknownCustomFields: false,
          }),
        );
      }
    }
    /** Сборка единого `WHERE` с подстановкой поисковой строки (для fallback раскладки, #1807). */
    const buildWhere = (search: string | undefined): Prisma.Sql =>
      Prisma.join(
        [
          ...whereParts,
          ...this.repo.feedFiltersSql(
            search ? { ...q, search } : { ...q, search: undefined },
            user.id,
            now,
            viewer.hiddenProjectIds,
          ),
          ...afterFeedParts,
        ],
        ' AND ',
      );

    // Группировка задаёт неявную первую сортировку; при пустом `ext.sort` сохраняем
    // дефолтный порядок канбана/списка (C5 #1319: activity / stage / number DESC).
    const { defaultOrder, sorts, cursor } = resolveTaskExtOrderAndCursor(q, ext, ctx);

    // Группы и итоги считаем только на первой странице; при пустой выдаче fallback обновляет всё вместе (#1807).
    const { page, groupsRow, totalsRow } = await runExtPageWithLayoutFallback({
      search: q.search,
      hasCursor: Boolean(cursor),
      buildWhere,
      loadPage: (where) => this.repo.page(where, sorts, cursor, q.limit, ctx, defaultOrder),
      loadGroups: async (where) =>
        !cursor && ext.group ? this.repo.groups(where, ext.group.field, ext.totals, ctx) : null,
      loadTotals: async (where) =>
        !cursor && ext.totals.length > 0 ? this.repo.totals(where, ext.totals, ctx) : null,
      probePage: (where) => this.repo.page(where, sorts, undefined, 1, ctx, defaultOrder),
    });

    const hasMore = page.ids.length > q.limit;
    const ids = page.ids.slice(0, q.limit);
    const values = page.sortValues.slice(0, q.limit);
    const last = ids.length - 1;
    const nextCursor =
      hasMore && last >= 0 ? encodeCursor({ o: values[last], id: ids[last]! }) : null;

    let items = await this.hydrate(user, viewer, ids, page.decided);
    if (q.includePrimaryAction && this.primaryActions) {
      items = await this.primaryActions.attach(user, items);
    }
    const groups: ListGroupBucket[] | undefined = groupsRow
      ? groupsRow.map((bucket) => ({
          key: bucket.key,
          count: bucket.count,
          totals: ext.totals.map((total, i) => ({
            fn: total.fn,
            value: normalizeTaskTotalValue(bucket.totals[i]),
          })),
        }))
      : undefined;
    const totals: ListTotalValue[] | undefined = totalsRow
      ? ext.totals.map((total, i) => ({
          fn: total.fn,
          value: normalizeTaskTotalValue(totalsRow[`t${i}`] ?? null),
        }))
      : undefined;
    return { items, nextCursor, ...(groups ? { groups } : {}), ...(totals ? { totals } : {}) };
  }

  /** WHERE выгрузки CSV (#435): та же видимость (журнал — «всё видимое
   * мне», scope all) + неснимаемая рамка проекта + фильтр вида. */
  async exportWhere(
    user: AuthUser,
    scope:
      | { kind: 'journal' }
      | { kind: 'project'; projectId: string }
      | { kind: 'type_default'; typeId: string },
    filter: ListFilter,
  ): Promise<{ where: Prisma.Sql; ctx: ListSqlContext }> {
    const viewer = await this.viewers.resolve(user);
    const [defs, stageFlags] = await Promise.all([
      this.customFields.definitions(),
      this.catalog.liveStageFlags('task'),
    ]);
    const ctx = taskListSqlContext(new Map(defs.map((d) => [d.id, d])), viewer.hiddenProjectIds);
    const stages = buildStageFlagIndex(stageFlags);
    const parts: Prisma.Sql[] = [visibleTasksSql(viewer, 'all')];
    if (scope.kind === 'project') {
      // Рамка скрытого закрытого проекта не возвращает задачи внешнему участнику (#1794).
      parts.push(
        viewer.hiddenProjectIds.includes(scope.projectId)
          ? Prisma.sql`FALSE`
          : Prisma.sql`t.project_id = ${scope.projectId}::uuid`,
      );
    }
    if (scope.kind === 'type_default') {
      // Список типа по умолчанию — записи этого типа (рамка типа).
      parts.push(Prisma.sql`t.type_id = ${scope.typeId}::uuid`);
    }
    if (filter.length > 0) parts.push(filterSql(filter, ctx, stages));
    return { where: Prisma.join(parts, ' AND '), ctx };
  }

  /** Поле запроса применимо к задачам (опечатка/чужая сущность — 422). */
  private assertFields(ext: ReturnType<typeof toListQueryExt>, ctx: ListSqlContext): void {
    for (const predicate of ext.filter) {
      if (predicate.kind === 'field') assertListField(predicate.field, ctx);
    }
    for (const sort of ext.sort) assertListField(sort.field, ctx);
    if (ext.group) assertListField(ext.group.field, ctx);
    for (const total of ext.totals) {
      if (total.fn !== 'count') assertListField(total.field, ctx);
    }
  }

  /** Строки страницы: полные TaskListRow по id (в порядке страницы) + DTO с
   * формульным состоянием и колонками решения. */
  private async hydrate(
    user: AuthUser,
    viewer: Viewer,
    ids: readonly string[],
    decided: ReadonlyMap<string, { by: string | null; at: Date | null }>,
  ): Promise<TaskListItem[]> {
    if (ids.length === 0) return [];
    const rows = await this.repo.rowsByIds(ids, viewer.id);
    const byId = new Map(rows.map((row) => [row.id, row]));
    const ordered = ids
      .map((id) => byId.get(id))
      .filter((row): row is TaskListRow => row !== undefined);
    const parentIds = ordered
      .map((row) => row.parentId)
      .filter((pid): pid is string => pid !== null);
    const visibleParentIds =
      parentIds.length > 0 && typeof this.repo.visibleTaskIds === 'function'
        ? await this.repo.visibleTaskIds(parentIds, visibleTasksWhere(viewer, 'all'))
        : undefined;
    let items = await this.mapper.toListItems(ordered, undefined, user, visibleParentIds);
    items = await withFormulaState(this.formulas, items, {
      registry: this.customFields,
      actor: user,
    });
    // «Кто решил» — ссылки актёров одним батчем; момент — ISO.
    const actorIds = [
      ...new Set(
        items
          .map((item) => decided.get(item.id)?.by)
          .filter((id): id is string => id !== null && id !== undefined),
      ),
    ];
    const refs = await this.mapper.refs(actorIds);
    return items.map((item) => {
      const decision = decided.get(item.id);
      return {
        ...item,
        decidedBy: decision?.by ? (refs.get(decision.by) ?? null) : null,
        decidedAt: decision?.at ? decision.at.toISOString() : null,
      };
    });
  }
}
