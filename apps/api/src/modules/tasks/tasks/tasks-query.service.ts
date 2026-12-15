import { Inject, Injectable, Optional } from '@nestjs/common';
import { z } from 'zod';
import type {
  AuthUser,
  ListTasksQuery,
  Paginated,
  TaskBranch,
  TaskChainNode,
  TaskDetail,
  TaskListItem,
  TaskStagesQuery,
  TaskStageWithCount,
  ProjectRef,
} from '@nodus/contracts';
import {
  customFieldIdOfKey,
  extractActorTokens,
  isLockableKey,
  normalizeTypeConfig,
  requiredCreateKeys,
  type FilterGroup,
} from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { filterTreeSql } from '../../../core/lists/filter-tree-sql.js';
import { buildStageFlagIndex } from '../../../core/lists/list-ext-sql.js';
import {
  EMPTY_RESOLVED_ACTORS,
  FILTER_ACTOR_RESOLVER,
  type FilterActorResolver,
} from '../../../core/ports/filter-actor-resolver.port.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { decodeCursor, encodeCursor } from '../../../core/pagination/cursor.util.js';
import { actorRoles, taskAccess } from '../access/task-access.js';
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
import { selfChainNode, TaskDtoMapper } from './task-dto.mapper.js';
import { buildTaskBranch } from './task-branch.js';
import { withFormulaState } from './task-formula-state.js';
import { stagesCatalog } from './task-stages-catalog.js';
import { taskModeWhere, taskStagesWhere } from './task-mode-where.js';
import { TasksQueryRepository, type TaskOrder } from './tasks-query.repository.js';
import { TasksExtRepository } from './tasks-ext.repository.js';
import { taskFilterSqlSpec, taskStagesBaseWhereSql } from './task-filter-sql.js';
import { TasksRepository } from './tasks.repository.js';
import { detailFieldLocks, detailLockKeys, detailLockUserIds } from './task-field-locks.dto.js';
import { resolveTaskDefaultTabs } from './task-default-tabs.helper.js';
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
  ) {}

  viewer(user: Pick<AuthUser, 'id' | 'permissions'>): Promise<Viewer> {
    return this.viewers.resolve(user);
  }

  /** Ссылки проектов задач для смотрящего: невидимые — пропущены (Т1). */
  private async projectsRefsFor(
    user: Pick<AuthUser, 'id' | 'permissions'>,
    rows: readonly { projectId: string | null }[],
  ): Promise<Map<string, ProjectRef>> {
    const ids = [
      ...new Set(rows.map((r) => r.projectId).filter((id): id is string => Boolean(id))),
    ];
    if (ids.length === 0) return new Map();
    const refs = await this.projects.refsFor(user, ids);
    return new Map(refs.map((ref) => [ref.id, ref]));
  }

  /** Задача, видимая пользователю, или 404 (чужое = «не найдено», без утечки). */
  async visibleRow(user: Pick<AuthUser, 'id' | 'permissions'>, id: string) {
    const viewer = await this.viewer(user);
    const row = await this.repo.findOne(
      { AND: [{ id }, visibleTasksWhere(viewer, 'all')] },
      user.id,
    );
    if (!row) throw DomainException.notFound('Task not found');
    return row;
  }

  /** id поддерева задачи (сам корень + живые потомки) — прокси репозитория
   *  для модулей-потребителей (#632 move-preview). */
  subtreeIds(id: string): Promise<string[]> {
    return this.reads.subtreeIds(id);
  }

  /** Видимые пользователю id из набора — ОДНИМ запросом (как ветка), а не
   *  N вызовами `visibleRow`: move-preview поддерева не должен стоить
   *  сотни запросов (#632, Р7). */
  async visibleIdsAmong(
    user: Pick<AuthUser, 'id' | 'permissions'>,
    ids: readonly string[],
  ): Promise<string[]> {
    if (ids.length === 0) return [];
    const viewer = await this.viewer(user);
    return this.reads.visibleIdsAmong([...ids], visibleTasksWhere(viewer, 'all'));
  }

  async list(user: AuthUser, q: ListTasksQuery): Promise<Paginated<TaskListItem>> {
    const viewer = await this.viewer(user);
    const me = user.id;
    const order = this.order(q);
    const now = new Date();
    const modeWhere = taskModeWhere(viewer, me, q, now);
    if (q.role === 'decider') modeWhere.push({ id: { in: [...(viewer.deciderTaskIds ?? [])] } });
    const { rows, sortKeys } = await this.reads.list(
      { AND: [...modeWhere, ...this.reads.feedFilters(q, me, now)] },
      order,
      q.limit,
      me,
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
    const baseItems = await this.mapper.toListItems(page, undefined, user);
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
      // Канбан раздела «Задачи» (с параметром `mode`) сортирует колонки по
      // последней активности (`updatedAt DESC`), чтобы свежие правки и сообщения
      // всегда поднимались наверх; проектная доска сохраняет ручной `stageOrder`.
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

  async detail(user: AuthUser, id: string): Promise<TaskDetail> {
    const row = await this.visibleRow(user, id);
    // Чтение карточки ничего не пишет и не блокирует задачу (Б1 аудита):
    // раунд сбора стартует только из мутаций — вход в статус, публикация,
    // смена состава источника.
    const viewer = await this.viewer(user);
    const [full, children, result] = await Promise.all([
      this.reads.findDetail(id),
      this.reads.listSubtasks(id, visibleTasksWhere(viewer, 'all'), SUBTASKS_LIMIT, user.id),
      this.results.findCurrent(id),
    ]);
    const observerIds = row.participants.filter((p) => p.role === 'observer').map((p) => p.userId);
    // Состав карточки по типу (#432, Р7): сервер собирает его сам, поэтому
    // он работает и для типа, невидимого зрителю (имя типа не раскрывается).
    const type = await this.catalog.typeById(row.typeId);
    // Замки записи (#496, Р10): только ключи ТЕКУЩЕГО типа — атрибут могли
    // снять с типа, и его замок в карточке уже мёртв (не показывается).
    const boundFieldIds = new Set(
      (
        await this.customFields.definitions({
          target: { kind: 'process_type', id: row.typeId },
        })
      ).map((definition) => definition.id),
    );
    // Право пути — часть `canEdit` замка (Р10): учитываем права руководства проекта (#1416).
    const baseRoles = actorRoles(row, user.id);
    const roles = this.projectRights
      ? await this.projectRights.supplement(baseRoles, user.id, row.projectId)
      : baseRoles;
    const access = taskAccess(roles, user.permissions);
    const lockKeys = detailLockKeys(row.fieldLocks, boundFieldIds);
    const refs = await this.mapper.refs([
      ...this.mapper.userIdsOf([row, ...children]),
      ...observerIds,
      ...(result ? [result.authorId] : []),
      ...detailLockUserIds(row.fieldLocks, lockKeys),
    ]);
    const catalog = await this.mapper.catalogOf([row, ...children]);
    const projectRefs = await this.projectsRefsFor(user, [row, ...children]);
    const cardConfig = normalizeTypeConfig(type?.config);
    const visibleProjectId = row.projectId && projectRefs.has(row.projectId) ? row.projectId : null;
    const defaultTabs = await resolveTaskDefaultTabs(
      cardConfig.defaultTabs,
      { id: row.id, projectId: visibleProjectId, nodeId: visibleProjectId ? row.nodeId : null },
      user,
      visibleTasksWhere(viewer, 'all'),
      { relations: this.relations, registries: this.registries, savedViews: this.savedViews },
    );
    const layout = {
      hiddenBlocks: cardConfig.card.hiddenBlocks,
      roleLabels: cardConfig.card.roleLabels,
      requiredKeys: type ? requiredCreateKeys(type.creationForm) : [],
      defaultTabs,
    };
    const origin = [
      // Узлы чата строятся только при чтении (по правам смотрящего, security-гейт #37).
      ...((full.origin as TaskChainNode[] | null) ?? []).filter((n) => n.kind !== 'chat_message'),
      ...(full.source === 'chat_message' && full.sourceId
        ? [await this.messageNode(full.sourceId, user.id)]
        : []),
    ];
    const [withFormulasParent, ...withFormulasChildren] = await withFormulaState(
      this.formulas,
      [row, ...children].map((item) => this.mapper.toListItem(item, refs, catalog, projectRefs)),
      { registry: this.customFields, actor: user },
    );
    const stageReadOnlyKeys = (catalog.stages.get(row.stageId)?.readOnlyFields ?? []).filter(
      (k) => {
        const cfId = customFieldIdOfKey(k);
        return isLockableKey(k) && (cfId === null || boundFieldIds.has(cfId));
      },
    );
    const visibleNodeId = visibleProjectId ? row.nodeId : null;
    const nodeRefInfo =
      visibleNodeId && this.nodeRefs ? (await this.nodeRefs.refs([visibleNodeId]))[0] : undefined;
    return {
      ...withFormulasParent!,
      // Свой маршрут задачи (по нему работают кнопки): тип может быть в
      // архиве — его задачи обязаны открываться (код-ревью #378).
      workflowId: full.workflowId,
      description: full.description,
      observers: observerIds.map((uid) => this.mapper.ref(refs, uid)),
      checklist: full.checklist.map((c) => ({ id: c.id, text: c.text, done: c.done })),
      subtasks: withFormulasChildren,
      chain: [
        ...origin,
        selfChainNode({
          ...row,
          stageName: catalog.stages.get(row.stageId)?.name ?? row.stageId,
        }),
      ],
      plannedMinutes: full.plannedMinutes,
      acceptRequired: full.acceptRequired,
      result: result
        ? {
            id: result.id,
            text: result.text,
            messageIds: result.messageIds as string[],
            attachmentIds: result.attachmentIds as string[],
            author: this.mapper.ref(refs, result.authorId),
            createdAt: result.createdAt.toISOString(),
          }
        : null,
      completedAt: full.completedAt?.toISOString() ?? null,
      customFieldRefs: withFormulasParent?.customFieldRefs ?? [],
      layout,
      // Замки записи (#496, Р10): кто и почему закрепил, `canEdit` по правилу замка.
      fieldLocks: detailFieldLocks(
        row.fieldLocks,
        lockKeys,
        user,
        row.creatorId,
        access.canEdit,
        (uid) => this.mapper.ref(refs, uid),
      ),
      ...(stageReadOnlyKeys.length > 0 ? { stageReadOnlyKeys } : {}),
      nodeRef: visibleNodeId && nodeRefInfo ? { id: nodeRefInfo.id, name: nodeRefInfo.name } : null,
      access,
      press: await this.press.viewForRecord('task', full.id, full.stageId, user.id, access.canEdit),
      createdAt: full.createdAt.toISOString(),
    };
  }

  /** Узел «сообщение чата» цепочки — по правам смотрящего (security-гейт #37). */
  private async messageNode(messageId: string, viewerId: string): Promise<TaskChainNode> {
    const snap = await this.messages.snapshot(messageId, viewerId);
    if (!snap) return { kind: 'chat_message', ref: 'Чат', label: 'Сообщение чата' };
    return {
      kind: 'chat_message',
      ref: snap.conversationTitle ?? 'Чат',
      label: snap.excerpt || 'Сообщение чата',
      entityId: snap.conversationId,
    };
  }

  /** Ветка от корневого предка; невидимые узлы маскируются: только номер,
   *  без названия и стадии (#343 — ход чужих задач не раскрывается). */
  async branch(user: AuthUser, id: string): Promise<TaskBranch> {
    await this.visibleRow(user, id);
    const viewer = await this.viewer(user);
    return buildTaskBranch(id, viewer, this.reads, this.catalog);
  }

  /** Каталог стадий со счётчиками (#378, #438, #1511, #1319): поддерживает режим экрана,
   *  роль, проект, тип, срез «Итог» и универсальный `filterTree` / `viewId` (паритет канбана I-F6). */
  async stages(user: AuthUser, q: TaskStagesQuery): Promise<TaskStageWithCount[]> {
    const viewer = await this.viewer(user);
    const now = new Date();
    if ((q.filterTree || q.viewId) && this.extRepo) {
      const sqlWhere = await this.stagesSqlWhere(user, viewer, q, now);
      return stagesCatalog(
        this.catalog,
        () => this.extRepo!.stageCountsSql(sqlWhere, now),
        q.typeId,
        user.id,
      );
    }
    const where = taskStagesWhere(viewer, user.id, q, now);
    return stagesCatalog(this.catalog, () => this.reads.stageCounts(where, now), q.typeId, user.id);
  }

  /** SQL `WHERE` для счётчиков стадий с `filterTree`/`viewId` (идентичен `TasksExtService.list`). */
  private async stagesSqlWhere(
    user: AuthUser,
    viewer: Viewer,
    q: TaskStagesQuery,
    now: Date,
  ): Promise<Prisma.Sql> {
    const [defs, stageFlags] = await Promise.all([
      this.customFields.definitions(),
      this.catalog.liveStageFlags('task'),
    ]);
    const parts = taskStagesBaseWhereSql(user, viewer, q, now);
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
    const filterSpec = taskFilterSqlSpec(
      new Map(defs.map((d) => [d.id, d])),
      buildStageFlagIndex(stageFlags),
    );
    if (viewTree) {
      parts.push(
        filterTreeSql(viewTree, filterSpec, resolvedActors, now, {
          tolerateUnknownCustomFields: true,
        }),
      );
    }
    if (q.filterTree) {
      parts.push(
        filterTreeSql(q.filterTree, filterSpec, resolvedActors, now, {
          tolerateUnknownCustomFields: false,
        }),
      );
    }
    return Prisma.join(parts, ' AND ');
  }
}
