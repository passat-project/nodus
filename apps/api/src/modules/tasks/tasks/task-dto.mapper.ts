import { Inject, Injectable, Optional } from '@nestjs/common';
import type {
  CustomFieldValues,
  ProcessTypeRef,
  StageColor,
  StageOutcome,
  TaskChainNode,
  TaskListItem,
  TaskPriority,
  TaskSource,
  TaskStage,
  TaskSystemState,
  UnreadBuckets,
  UserRef,
  ProjectRef,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import {
  PROCESS_CATALOG_READER,
  type CatalogStage,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import {
  PROJECT_READER,
  type ProjectActor,
  type ProjectReader,
} from '../../projects/ports/project-reader.port.js';
import {
  WORKFLOW_PRESS,
  type OpenRoundAwaitingBatchItem,
  type WorkflowPress,
} from '../../workflows/press/workflow-press.port.js';
import { CHAT_MESSAGE_ACCESS, type ChatMessageAccess } from '../../chat/message-access.port.js';
import { buildTaskAwaiting } from './task-awaiting.helper.js';
import type { TaskListRow } from './task-row.js';

export type RefMap = Map<string, UserRef>;

/** Каталоги для строки DTO: тип и стадия — данные модуля «Процессы». */
export interface CatalogMaps {
  types: Map<string, ProcessTypeRef>;
  stages: Map<string, CatalogStage>;
}

const UNKNOWN_USER = (id: string): UserRef => ({ id, displayName: '—', avatarUrl: null });

const UNKNOWN_TYPE = (id: string): ProcessTypeRef => ({
  id,
  code: 'unknown',
  name: '—',
  category: 'task',
  icon: 'file-text',
  color: 'neutral',
});

const UNKNOWN_STAGE = (id: string): CatalogStage => ({
  id,
  workflowId: '',
  code: null,
  name: '—',
  color: 'neutral',
  sortOrder: 0,
  systemState: 'backlog',
  outcome: null,
  isInitial: false,
  archivedAt: null,
});

/** Преобразует стадию из каталога процессов в DTO `TaskStage` (включая метаданные массовых переходов, #1970). */
export function stageDto(s: {
  id: string;
  name: string;
  sortOrder: number;
  systemState: string;
  color: string;
  outcome?: string | null;
  bulkDirectFromStageIds?: string[];
  bulkFormOnlyFromStageIds?: string[];
}): TaskStage {
  return {
    id: s.id,
    name: s.name,
    order: s.sortOrder,
    systemState: s.systemState as TaskSystemState,
    color: s.color as StageColor,
    ...(s.outcome ? { outcome: s.outcome as StageOutcome } : {}),
    ...(s.bulkDirectFromStageIds !== undefined
      ? { bulkDirectFromStageIds: s.bulkDirectFromStageIds }
      : {}),
    ...(s.bulkFormOnlyFromStageIds !== undefined
      ? { bulkFormOnlyFromStageIds: s.bulkFormOnlyFromStageIds }
      : {}),
  };
}

/** Узел цепочки самой задачи (последний в chain). */
export function selfChainNode(row: {
  id: string;
  number: number;
  title: string;
  stageName: string;
}): TaskChainNode {
  return {
    kind: 'task',
    ref: `ПП-${row.number}`,
    label: row.title,
    state: row.stageName,
    entityId: row.id,
  };
}

/**
 * Строки задач → DTO контракта. Профили — одним батчем через read-порт
 * (ADR-0012); тип и стадия — батчем через read-порт «Процессов»
 * (ADR-0024: FK между модулями нет); проект задачи — read-порт проектов
 * (#52 Р13): ссылка видна только тому, кому виден сам проект.
 */
@Injectable()
export class TaskDtoMapper {
  constructor(
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    @Inject(PROCESS_CATALOG_READER) private readonly catalog: ProcessCatalogReader,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Optional() @Inject(WORKFLOW_PRESS) private readonly press?: WorkflowPress,
    @Optional() @Inject(CHAT_MESSAGE_ACCESS) private readonly chatAccess?: ChatMessageAccess,
  ) {}

  async refs(userIds: Iterable<string>, tx?: TransactionClient): Promise<RefMap> {
    const list = await this.profiles.findRefs([...new Set(userIds)], tx);
    return new Map(list.map((r) => [r.id, r]));
  }

  ref(map: RefMap, id: string): UserRef {
    return map.get(id) ?? UNKNOWN_USER(id);
  }

  userIdsOf(rows: TaskListRow[]): string[] {
    return rows.flatMap((r) => {
      const holders = (r as { actionHolders?: readonly { userId: string }[] }).actionHolders ?? [];
      return [
        r.creatorId,
        r.assigneeId,
        ...r.participants.map((p) => p.userId),
        ...holders.map((h) => h.userId),
      ];
    });
  }

  /** Каталоги типов и стадий для набора строк (один запрос на каждый, включая видимую стадию родителя). */
  async catalogOf(
    rows: TaskListRow[],
    visibleParentIds?: ReadonlySet<string>,
  ): Promise<CatalogMaps> {
    const stageIds = new Set<string>();
    for (const r of rows) {
      stageIds.add(r.stageId);
      const canSeeParent =
        !visibleParentIds || (r.parentId !== null && visibleParentIds.has(r.parentId));
      const pStageId = canSeeParent
        ? (r as { parent?: { stageId?: string } | null }).parent?.stageId
        : undefined;
      if (pStageId) stageIds.add(pStageId);
    }
    const [types, stages] = await Promise.all([
      this.catalog.typeRefs([...new Set(rows.map((r) => r.typeId))]),
      this.catalog.stagesByIds([...stageIds]),
    ]);
    return {
      types: new Map(types.map((t) => [t.id, t])),
      stages: new Map(stages.map((s) => [s.id, s])),
    };
  }

  async toListItems(
    rows: TaskListRow[],
    tx?: TransactionClient,
    actor?: ProjectActor,
    visibleParentIds?: ReadonlySet<string>,
  ): Promise<TaskListItem[]> {
    const projectIds = [
      ...new Set(rows.map((r) => r.projectId).filter((id): id is string => Boolean(id))),
    ];
    const openTaskIds = rows.filter((r) => r.systemState !== 'closed').map((r) => r.id);
    const taskIds = rows.map((r) => r.id);
    const openRoundsPromise =
      openTaskIds.length > 0 && this.press?.openRoundsAwaitingBatch
        ? this.press.openRoundsAwaitingBatch(tx, 'task', openTaskIds)
        : Promise.resolve(new Map<string, OpenRoundAwaitingBatchItem>());
    const unreadBucketsPromise =
      actor && taskIds.length > 0 && this.chatAccess?.taskUnreadBuckets
        ? this.chatAccess.taskUnreadBuckets(taskIds, actor.id, tx)
        : Promise.resolve<Map<string, UnreadBuckets> | null>(null);
    const unreadPromise =
      actor &&
      taskIds.length > 0 &&
      !this.chatAccess?.taskUnreadBuckets &&
      this.chatAccess?.taskUnreadCounts
        ? this.chatAccess.taskUnreadCounts(taskIds, actor.id, tx)
        : Promise.resolve(new Map<string, number>());
    // Параллелим `catalogOf`, `projects` и `unreadCounts` с цепочкой `openRounds → refs`, чтобы не
    // добавлять последовательный RTT на горячем пути канбана и таблиц задач (#2018, #2028).
    const [roundsAndRefs, catalog, projectMap, unreadBucketsMap, unreadMap] = await Promise.all([
      openRoundsPromise.then(async (openRounds) => {
        const pressUserIds: string[] = [];
        for (const round of openRounds.values()) {
          for (const entry of round.entries) {
            if (entry.state !== 'excluded') pressUserIds.push(entry.userId);
          }
        }
        const map = await this.refs([...this.userIdsOf(rows), ...pressUserIds], tx);
        return { openRounds, map };
      }),
      this.catalogOf(rows, visibleParentIds),
      actor && projectIds.length > 0
        ? (this.projects.taskProjectRefsFor
            ? this.projects.taskProjectRefsFor(actor, projectIds)
            : this.projects.refsFor(actor, projectIds)
          ).then((refs) => new Map(refs.map((ref) => [ref.id, ref])))
        : Promise.resolve(new Map<string, ProjectRef>()),
      unreadBucketsPromise,
      unreadPromise,
    ]);
    const { openRounds, map } = roundsAndRefs;
    return rows.map((r) => {
      const buckets = unreadBucketsMap?.get(r.id);
      const count = buckets
        ? buckets.urgent + buckets.important + buckets.normal
        : (unreadMap.get(r.id) ?? 0);
      return this.toListItem(
        r,
        map,
        catalog,
        projectMap,
        visibleParentIds,
        openRounds.get(r.id) ?? null,
        count,
        buckets,
      );
    });
  }

  toListItem(
    r: TaskListRow,
    map: RefMap,
    catalog: CatalogMaps,
    projects: ReadonlyMap<string, ProjectRef> = new Map(),
    visibleParentIds?: ReadonlySet<string>,
    pressRound?: OpenRoundAwaitingBatchItem | null,
    unreadCommentsCount = 0,
    unreadCommentsBuckets?: UnreadBuckets,
  ): TaskListItem {
    const project = r.projectId ? (projects.get(r.projectId) ?? null) : null;
    // Внешний участник задачи закрытого проекта (`accessible === false`) не видит
    // структуру папок проекта — `nodeId` маскируется в `null` (#1794).
    const canSeeProjectStructure =
      !r.projectId || (project !== null && project.accessible !== false);
    const parentId =
      r.parentId && (!visibleParentIds || visibleParentIds.has(r.parentId)) ? r.parentId : null;
    const parentRow = (
      r as {
        parent?: {
          number: number;
          title?: string;
          stageId?: string;
          deletedAt: Date | null;
        } | null;
      }
    ).parent;
    const liveParent = parentId && parentRow && !parentRow.deletedAt ? parentRow : null;
    const parentNumber = liveParent ? liveParent.number : null;
    const parentTitle = liveParent?.title ?? null;
    const parentStageName = liveParent?.stageId
      ? (catalog.stages.get(liveParent.stageId)?.name ?? null)
      : null;
    const countRow = (r as { _count?: { attachments?: number } })._count;
    const actionHolders =
      (r as { actionHolders?: readonly { userId: string }[] }).actionHolders ?? [];
    const awaiting = buildTaskAwaiting({
      systemState: r.systemState,
      stageId: r.stageId,
      actionHolderUserIds: actionHolders.map((h) => h.userId),
      pressRound: pressRound ?? null,
      refs: map,
    });
    return {
      id: r.id,
      number: r.number,
      title: r.title,
      type: catalog.types.get(r.typeId) ?? UNKNOWN_TYPE(r.typeId),
      stage: stageDto(catalog.stages.get(r.stageId) ?? UNKNOWN_STAGE(r.stageId)),
      // Поле оставлено в контракте как null до фазы contract (#439) после снятия «Моего плана» (#438).
      personalStageId: null,
      priority: r.priority as TaskPriority,
      deadline: r.deadline?.toISOString() ?? null,
      creator: this.ref(map, r.creatorId),
      assignee: this.ref(map, r.assigneeId),
      participants: r.participants
        .filter((p) => p.role === 'coexecutor')
        .map((p) => this.ref(map, p.userId)),
      observers: r.participants
        .filter((p) => p.role === 'observer')
        .map((p) => this.ref(map, p.userId)),
      awaiting,
      // Видимый проект — полная ссылка; закрытый проект внешнего участника — некликабельный реф (`accessible: false`).
      project,
      parentId,
      parentNumber,
      parentTitle,
      parentStageName,
      // Узел структуры проекта (#467): null — «Без узла» или скрытая структура закрытого проекта (#1794).
      nodeId: canSeeProjectStructure ? r.nodeId : null,
      spentMinutes: r.spentMinutes,
      plannedMinutes: r.plannedMinutes,
      commentsCount: r.commentsCount,
      unreadCommentsCount,
      ...(unreadCommentsBuckets ? { unreadCommentsBuckets } : {}),
      attachmentsCount: countRow?.attachments ?? 0,
      checklistDone: r.checklistDone,
      checklistTotal: r.checklistTotal,
      source: r.source as TaskSource,
      customFields: (r.customFields ?? {}) as CustomFieldValues,
      updatedAt: r.updatedAt.toISOString(),
    };
  }
}
