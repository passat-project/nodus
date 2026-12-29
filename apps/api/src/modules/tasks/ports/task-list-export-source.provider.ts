import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  getLayoutFallbackQuery,
  listsStrings,
  Permission,
  type AuthUser,
  type CustomFieldDefinition,
  type ListEntity,
  type ListSort,
} from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';

import { filterTreeSql } from '../../../core/lists/filter-tree-sql.js';
import { formatCfValue } from '../../../core/lists/list-cf-format.js';
import {
  buildStageFlagIndex,
  filterSql,
  type ListExtCursor,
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
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { ViewerResolver, visibleTasksSql } from '../access/task-visibility.js';
import { TaskHoldersRepository } from '../holders/task-holders.repository.js';
import { TaskDtoMapper } from '../tasks/task-dto.mapper.js';
import { taskFilterSqlSpec } from '../tasks/task-filter-sql.js';
import { buildTaskSearchSql } from '../tasks/tasks-ext-sql.helper.js';
import { TasksExtRepository, taskListSqlContext } from '../tasks/tasks-ext.repository.js';
import type {
  ListExportQuery,
  ListExportRow,
  ListExportSource,
} from '../../views/list-export-source.port.js';

/** Порция строк между разрешениями имён (один батч ссылок на порцию). */
const CHUNK = 500;

/**
 * Источник строк выгрузки CSV «задачи» (#435): та же видимость/рамка/фильтр/
 * сортировка, что у ext-списка (visibleTasksSql + фильтр #635). Системные
 * колонки разрешаются в показательные значения (имена статусов, типов, людей,
 * проектов, папок); атрибуты — реестр (refsMany) и общий форматер значений.
 */
@Injectable()
export class TaskListExportSource implements ListExportSource {
  constructor(
    private readonly repo: TasksExtRepository,
    private readonly viewers: ViewerResolver,
    private readonly mapper: TaskDtoMapper,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields: CustomFieldRegistry,
    @Inject(PROCESS_CATALOG_READER) private readonly catalog: ProcessCatalogReader,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Optional() private readonly holders?: TaskHoldersRepository,
  ) {}

  supports(entity: ListEntity): boolean {
    return entity === 'task';
  }

  async count(actor: AuthUser, query: ListExportQuery): Promise<number> {
    const prepared = await this.prepareExportContext(actor, query);
    const total = await this.repo.count(prepared.buildWhere(query.search));
    if (total > 0 || !query.search) return total;
    const flipped = getLayoutFallbackQuery(query.search);
    if (!flipped) return total;
    return this.repo.count(prepared.buildWhere(flipped));
  }

  async *rows(
    actor: AuthUser,
    query: ListExportQuery,
    chunk = CHUNK,
  ): AsyncGenerator<ListExportRow, void, void> {
    const sorts: ListSort[] =
      query.sort.length > 0 ? query.sort : [{ field: 'number', dir: 'desc' }];
    const prepared = await this.prepareExportContext(actor, query);
    let where = prepared.buildWhere(query.search);
    let cursor: ListExtCursor | undefined;
    let firstPage = await this.repo.exportPage(where, sorts, cursor, chunk, prepared.ctx);
    // Fallback по раскладке клавиатуры (паритет с TasksQueryService, #1807, #1970):
    // переиспользуем базовый WHERE и `viewers.resolve()` без повторных запросов к БД.
    if (firstPage.rows.length === 0 && query.search) {
      const flipped = getLayoutFallbackQuery(query.search);
      if (flipped) {
        where = prepared.buildWhere(flipped);
        firstPage = await this.repo.exportPage(where, sorts, cursor, chunk, prepared.ctx);
      }
    }
    if (firstPage.rows.length === 0) return;
    yield* await this.hydrateChunk(actor, firstPage.rows, prepared.defOf);
    cursor = firstPage.next ?? undefined;
    while (cursor) {
      const page = await this.repo.exportPage(where, sorts, cursor, chunk, prepared.ctx);
      if (page.rows.length === 0) break;
      yield* await this.hydrateChunk(actor, page.rows, prepared.defOf);
      cursor = page.next ?? undefined;
    }
  }

  /**
   * Готовит неизменный базовый WHERE (видимость + рамка + фильтры), SQL-контекст и реестр атрибутов
   * один раз на запрос и возвращает построитель `buildWhere(search?)` для первичного запроса и fallback (#1970).
   */
  private async prepareExportContext(
    actor: AuthUser,
    query: ListExportQuery,
  ): Promise<{
    buildWhere: (search?: string) => Prisma.Sql;
    ctx: ListSqlContext;
    defOf: Map<string, CustomFieldDefinition>;
  }> {
    if (!actor.permissions.includes(Permission.TASK_EXPORT)) {
      throw DomainException.forbidden('Task export not allowed');
    }
    const viewer = await this.viewers.resolve(actor);
    const [defs, stageFlags] = await Promise.all([
      this.customFields.definitions(),
      this.catalog.liveStageFlags('task'),
    ]);
    const defOf = new Map(defs.map((d) => [d.id, d]));
    // Маскируем скрытые закрытые проекты и в контексте SQL-фильтра/сортировки выгрузки (#1794).
    const ctx = taskListSqlContext(defOf, viewer.hiddenProjectIds);
    const baseParts: Prisma.Sql[] = [visibleTasksSql(viewer, 'all')];
    if (query.scope.kind === 'project') {
      // Рамка скрытого закрытого проекта для внешнего участника даёт пустой набор (#1794).
      baseParts.push(
        viewer.hiddenProjectIds.includes(query.scope.projectId)
          ? Prisma.sql`FALSE`
          : Prisma.sql`t.project_id = ${query.scope.projectId}::uuid`,
      );
    }
    if (query.scope.kind === 'type_default') {
      baseParts.push(Prisma.sql`t.type_id = ${query.scope.typeId}::uuid`);
    }
    const stageIdx = buildStageFlagIndex(stageFlags);
    if (query.filter.length > 0) {
      baseParts.push(filterSql(query.filter, ctx, stageIdx));
    }
    if (query.filterTrees && query.filterTrees.length > 0) {
      baseParts.push(
        filterTreeSql(
          query.filterTrees,
          taskFilterSqlSpec(defOf, stageIdx, viewer.hiddenProjectIds),
          query.resolvedActors,
          new Date(),
          { tolerateUnknownCustomFields: true },
        ),
      );
    }
    const buildWhere = (search?: string): Prisma.Sql => {
      const trimmedSearch = search?.trim();
      const parts = trimmedSearch ? [...baseParts, buildTaskSearchSql(trimmedSearch)] : baseParts;
      return Prisma.join(parts, ' AND ');
    };
    return { buildWhere, ctx, defOf };
  }

  /** Имена ссылок одним батчем на порцию; значения — показательные. */
  private async *hydrateChunk(
    actor: AuthUser,
    rows: Awaited<ReturnType<TasksExtRepository['exportPage']>>['rows'],
    defOf: ReadonlyMap<string, CustomFieldDefinition>,
  ): AsyncGenerator<ListExportRow, void, void> {
    const openTaskIds = rows.filter((r) => r.systemState !== 'closed').map((r) => r.id);
    const holdersPromise =
      openTaskIds.length > 0 && this.holders && typeof this.holders.holdersByTaskIds === 'function'
        ? this.holders.holdersByTaskIds(openTaskIds)
        : Promise.resolve(new Map<string, string[]>());
    // Параллелим батч держателей (только открытые задачи) с загрузкой стадий, типов, проектов и CF (#2018).
    const [stages, types, holdersAndUsers, projects, cfRefs] = await Promise.all([
      this.catalog.stagesByIds([...new Set(rows.map((r) => r.stageId))]),
      this.catalog.typeRefs([...new Set(rows.map((r) => r.typeId))]),
      holdersPromise.then(async (holdersByTask) => {
        const holderUserIds: string[] = [];
        for (const ids of holdersByTask.values()) {
          for (const uid of ids) holderUserIds.push(uid);
        }
        const users = await this.mapper.refs([
          ...new Set([
            ...rows.flatMap((r) => [
              r.assigneeId,
              ...(r.creatorId ? [r.creatorId] : []),
              ...(r.decidedBy ? [r.decidedBy] : []),
            ]),
            ...holderUserIds,
          ]),
        ]);
        return { holdersByTask, users };
      }),
      this.projects.refsFor(
        actor,
        rows.map((r) => r.projectId).filter((id): id is string => id !== null),
      ),
      this.customFields.refsMany(
        rows.map((r) => (r.customFields ?? {}) as Record<string, never>),
        actor,
      ),
    ]);
    const { holdersByTask, users } = holdersAndUsers;
    const stageNames = new Map(stages.map((s) => [s.id, s.name]));
    const typeNames = new Map(types.map((t) => [t.id, t.name]));
    const projectNames = new Map(projects.map((p) => [p.id, p.name]));
    // Структура папок закрытого проекта скрыта от внешних участников задач (#1794):
    // запрашиваем имена только для узлов видимых актёру проектов.
    const visibleNodeIds = rows
      .filter((r) => r.nodeId !== null && (!r.projectId || projectNames.has(r.projectId)))
      .map((r) => r.nodeId!);
    const nodes =
      visibleNodeIds.length > 0
        ? await this.projects.numberContext([], visibleNodeIds)
        : { projects: [], nodes: [] };
    const nodeNames = new Map(nodes.nodes.map((n) => [n.id, n.name]));
    const refNames = new Map<string, string | null>(cfRefs.map((ref) => [ref.id, ref.name]));

    for (const row of rows) {
      const canSeeFolder = !row.projectId || projectNames.has(row.projectId);
      const awaitingNames =
        row.systemState === 'closed'
          ? []
          : [...new Set(holdersByTask.get(row.id) ?? [])]
              .map((uid) => users.get(uid)?.displayName)
              .filter((name): name is string => Boolean(name));
      const values: Record<string, string | number | null> = {
        number: `ПП-${row.number}`,
        title: row.title,
        stage: stageNames.get(row.stageId) ?? null,
        deadline: row.deadline?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
        assignee: row.assigneeId ? (users.get(row.assigneeId)?.displayName ?? null) : null,
        creator: row.creatorId ? (users.get(row.creatorId)?.displayName ?? null) : null,
        awaiting: awaitingNames.length > 0 ? awaitingNames.join(', ') : null,
        type: typeNames.get(row.typeId) ?? null,
        project: row.projectId ? (projectNames.get(row.projectId) ?? null) : null,
        folder: canSeeFolder && row.nodeId ? (nodeNames.get(row.nodeId) ?? null) : null,
        decidedBy: row.decidedBy ? (users.get(row.decidedBy)?.displayName ?? null) : null,
        decidedAt: row.decidedAt?.toISOString() ?? null,
        systemState: row.systemState ?? null,
        completedAt: row.completedAt?.toISOString() ?? null,
      };
      const raw = (row.customFields ?? {}) as Record<string, unknown>;
      for (const [fieldId, def] of defOf) {
        values[`cf.${fieldId}`] = formatCfValue(def, raw[fieldId], refNames, BOOL_LABELS);
      }
      yield { id: row.id, values };
    }
  }
}

const BOOL_LABELS = listsStrings.boolLabels;
