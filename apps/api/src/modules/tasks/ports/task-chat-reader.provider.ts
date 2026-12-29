/* eslint-disable nodus-internal/max-lines-warn -- реализация read-порта задач для чата (видимость, конфиденциальность, тихое вступление #1711/#1961) */
import { Inject, Injectable, Optional } from '@nestjs/common';
import type { TaskRef } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { actorRoles, buildTaskAccessOptions, taskAccess } from '../access/task-access.js';
import { TaskDecidersRepository } from '../access/task-deciders.repository.js';
import { TaskDeciders } from '../access/task-deciders.service.js';
import { ViewerResolver, visibleTasksWhere } from '../access/task-visibility.js';
import { TaskAttachmentsRepository } from '../attachments/task-attachments.repository.js';
import { filterSecretProjectAudience } from '../tasks/task-project-move.guard.js';
import { TasksQueryRepository } from '../tasks/tasks-query.repository.js';
import {
  resolveConfidentialTaskIdsForChat,
  resolveVisibleTaskIdsForChat,
  TASK_CHAT_CAN_VIEW_SELECT,
} from './task-chat-can-view.helper.js';
import { canJoinTaskAsObserver, joinTaskAsObserverTx } from './task-chat-join.helper.js';
import type { TaskChatReader, TaskChatRoster, TaskFeedMeta } from './task-chat-reader.port.js';

/** Реализация read-порта задач для чата (таблицы задач — через репозиторий
 *  чтений модуля, наружу — только интерфейс порта). */
@Injectable()
export class TaskChatReaderProvider implements TaskChatReader {
  constructor(
    private readonly reads: TasksQueryRepository,
    private readonly deciderTasks: TaskDecidersRepository,
    private readonly viewers: ViewerResolver,
    private readonly deciders: TaskDeciders,
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly eventBus?: EventBus,
    @Optional() private readonly flags?: FeatureFlagService,
    @Optional() @Inject(PROCESS_CATALOG_READER) private readonly catalog?: ProcessCatalogReader,
    @Optional() @Inject(USER_PROFILE_READER) private readonly userProfiles?: UserProfileReader,
    @Optional() private readonly attachments?: TaskAttachmentsRepository,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
  ) {}

  async roster(taskId: string): Promise<TaskChatRoster | null> {
    const task = await this.reads.findLiveRoster(taskId);
    if (!task) return null;
    const members = new Map<string, boolean>([
      [task.creatorId, false],
      [task.assigneeId, false],
    ]);
    for (const p of task.participants) {
      if (!members.has(p.userId)) members.set(p.userId, p.role === 'observer');
    }
    let userIds = [...members.keys()];
    // Закрытый проект (#1794): в АКТИВНОЙ задаче прямые участники (включая
    // привлечённых вне проекта) состоят в чате этой задачи; после закрытия задачи
    // (`systemState === 'closed'`) внешние участники исключаются из ростера чата.
    if (this.projects && task.projectId && task.systemState === 'closed') {
      userIds = await filterSecretProjectAudience(this.projects, task.projectId, userIds);
    }
    // Деактивированные/удалённые сотрудники не включаются в состав чата (#1711).
    if (this.userProfiles && userIds.length > 0) {
      userIds = await this.userProfiles.filterActiveUserIds(userIds);
    }
    return {
      creatorId: task.creatorId,
      members: userIds.map((userId) => ({ userId, muted: members.get(userId) ?? false })),
    };
  }

  async refs(taskIds: string[]): Promise<TaskRef[]> {
    if (taskIds.length === 0) return [];
    const rows = await this.reads.findRefs(taskIds);
    const typeIds = [...new Set(rows.map((r) => r.typeId))];
    const assigneeIds = [...new Set(rows.map((r) => r.assigneeId).filter(Boolean))];
    const stageIds = [...new Set(rows.map((r) => r.stageId).filter(Boolean))];
    const [typeList, userList, stageList] = await Promise.all([
      this.catalog && typeIds.length > 0 ? this.catalog.typeRefs(typeIds) : Promise.resolve([]),
      this.userProfiles && assigneeIds.length > 0
        ? this.userProfiles.findRefs(assigneeIds)
        : Promise.resolve([]),
      this.catalog && stageIds.length > 0
        ? this.catalog.stagesByIds(stageIds)
        : Promise.resolve([]),
    ]);
    const types = new Map(typeList.map((t) => [t.id, t]));
    const users = new Map(userList.map((u) => [u.id, u]));
    const stages = new Map(stageList.map((s) => [s.id, s.name]));
    return rows.map((r) => ({
      id: r.id,
      number: r.number,
      title: r.title,
      ...(types.has(r.typeId) ? { type: types.get(r.typeId) } : {}),
      ...(r.assigneeId && users.has(r.assigneeId) ? { assignee: users.get(r.assigneeId) } : {}),
      ...(r.deadline ? { dueDate: r.deadline.toISOString() } : {}),
      ...(r.stageId && stages.has(r.stageId) ? { stageName: stages.get(r.stageId) } : {}),
    }));
  }

  /** Поиск бесед задач по названию/номеру (#956): id задач, дальше chat
   *  фильтрует свои `task_id` (кросс-модульного чтения нет). */
  searchIds(query: string, limit: number): Promise<string[]> {
    return this.reads.findIdsBySearch(query, limit);
  }

  async canView(
    taskId: string,
    user: { id: string; permissions: readonly string[] },
  ): Promise<boolean> {
    if (!this.prisma) {
      // Совместимость с unit-моками без Prisma: свежий scope проектов (0 мс отзыв).
      const viewer = await this.viewers.resolve(user, { freshProjects: true });
      return this.reads.isVisible(taskId, visibleTasksWhere(viewer, 'all'));
    }
    return (await this.canViewMany([taskId], user)).has(taskId);
  }

  /** Батчевая проверка видимости задач без загрузки всех проектов компании (#1714). */
  canViewMany(
    taskIds: readonly string[],
    user: { id: string; permissions: readonly string[] },
  ): Promise<Set<string>> {
    const prisma = this.prisma;
    return resolveVisibleTaskIdsForChat(
      {
        loadRows: prisma
          ? (ids) =>
              prisma.task.findMany({
                where: { id: { in: [...ids] } },
                select: TASK_CHAT_CAN_VIEW_SELECT,
              })
          : undefined,
        reads: this.reads,
        viewers: this.viewers,
        projects: this.projects,
      },
      taskIds,
      user,
    );
  }

  /** Решающий текущего шага (#433): видимость уже включает его, но чат и
   *  файлы открываются только по этому признаку, не по любому view_all.
   *  Двойной гейт: видимость задачи (те же правила, что список) + источник. */
  async isDecider(taskId: string, userId: string): Promise<boolean> {
    const viewer = await this.viewers.resolve({ id: userId, permissions: [] });
    if (!(await this.reads.isVisible(taskId, visibleTasksWhere(viewer, 'all')))) return false;
    const task = await this.deciderTasks.findTask(taskId);
    if (!task) return false;
    return this.deciders.isDeciderNow(undefined, task, userId);
  }

  /** Гейтованный набор решающего (#952): кандидаты `taskIdsFor` проходят ту
   *  же видимость, что список задач, — конфиденциальная вне участия и
   *  скрытый секретный проект не открывают чат через поиск. */
  async deciderTaskIds(userId: string): Promise<string[]> {
    if (this.flags && !(await this.flags.isEnabled('tasks'))) return [];
    const candidates = await this.deciders.taskIdsFor(userId);
    if (candidates.length === 0) return [];
    const viewer = await this.viewers.resolve({ id: userId, permissions: [] });
    return this.reads.visibleIds(candidates, visibleTasksWhere(viewer, 'all'));
  }

  /** Вправе ли пользователь добавлять наблюдателей в задачу (#440, #1794):
   *  видимость задачи + матрица прав `canManageParticipants` + в закрытом проекте
   *  запрет для внешних участников задачи (гость не приглашает через `@mention`). */
  async canInviteObservers(
    taskId: string,
    user: { id: string; permissions: readonly string[] },
  ): Promise<boolean> {
    const viewer = await this.viewers.resolve(user);
    if (!(await this.reads.isVisible(taskId, visibleTasksWhere(viewer, 'all')))) return false;
    const task = await this.reads.findLiveRoster(taskId);
    if (!task) return false;
    if (
      !taskAccess(actorRoles(task, user.id), user.permissions, buildTaskAccessOptions(task, viewer))
        .canManageParticipants
    ) {
      return false;
    }
    if (task.projectId && this.projects?.canActorManageTaskParticipants) {
      return this.projects.canActorManageTaskParticipants(user, task.projectId);
    }
    return true;
  }

  /**
   * Возвращает id конфиденциальных, удалённых, отсутствующих задач ИЛИ задач секретных проектов
   * из пачки (fail-closed, ADR-0050, #1251, #1264, #1709).
   */
  confidentialTaskIds(taskIds: readonly string[], tx?: TransactionClient): Promise<Set<string>> {
    return resolveConfidentialTaskIdsForChat(this.reads, this.projects, taskIds, tx);
  }

  /** Возвращает id мягко удалённых или отсутствующих задач из пачки (#1264). */
  deletedTaskIds(taskIds: readonly string[]): Promise<Set<string>> {
    return this.reads.findDeletedIds(taskIds);
  }

  async projectIdAndClosed(
    taskId: string,
    tx?: TransactionClient,
  ): Promise<{ projectId: string | null; closed: boolean; deleted: boolean } | null> {
    const client = tx ?? this.prisma;
    if (!client) return null;
    const row = await client.task.findUnique({
      where: { id: taskId },
      select: { projectId: true, systemState: true, deletedAt: true },
    });
    if (!row) return null;
    return {
      projectId: row.projectId,
      closed: row.deletedAt !== null || row.systemState === 'closed',
      deleted: row.deletedAt !== null,
    };
  }

  /** Батч-чтение приватности и проекта задач под `ORDER BY id ASC FOR SHARE` внутри `tx` (#2006). */
  async forwardPrivacyStates(
    taskIds: readonly string[],
    tx: TransactionClient,
  ): Promise<Map<string, { projectId: string | null; confidential: boolean; deleted: boolean }>> {
    const unique = [...new Set(taskIds)].sort();
    if (unique.length === 0) return new Map();
    const rows = await tx.$queryRaw<
      { id: string; project_id: string | null; confidential: boolean; deleted_at: Date | null }[]
    >(Prisma.sql`
      SELECT id, project_id, confidential, deleted_at
      FROM tasks
      WHERE id = ANY(${unique}::uuid[])
      ORDER BY id ASC
      FOR SHARE
    `);
    return new Map(
      rows.map((row) => [
        row.id,
        {
          projectId: row.project_id,
          confidential: row.confidential,
          deleted: row.deleted_at !== null,
        },
      ]),
    );
  }

  async visibleTaskIdsInProject(
    actor: { id: string; permissions: readonly string[] },
    projectId: string,
    onlyIds?: readonly string[],
  ): Promise<string[]> {
    if (!this.prisma) return [];
    if (onlyIds !== undefined && onlyIds.length === 0) return [];
    if (this.flags && !(await this.flags.isEnabled('tasks'))) return [];
    const viewer = await this.viewers.resolve(actor);
    const rows = await this.prisma.task.findMany({
      where: {
        AND: [
          visibleTasksWhere(viewer, 'all'),
          { projectId, deletedAt: null },
          ...(onlyIds ? [{ id: { in: [...onlyIds] } }] : []),
        ],
      },
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  async taskFeedMeta(taskIds: readonly string[]): Promise<TaskFeedMeta[]> {
    const unique = [...new Set(taskIds)];
    if (!this.prisma || unique.length === 0) return [];
    const tasks = await this.prisma.task.findMany({
      where: { id: { in: unique }, deletedAt: null },
      select: {
        id: true,
        number: true,
        title: true,
        stageId: true,
        systemState: true,
        confidential: true,
      },
    });
    const stageIds = [...new Set(tasks.map((t) => t.stageId))];
    const stages =
      stageIds.length > 0
        ? await this.prisma.workflowStage.findMany({
            where: { id: { in: stageIds } },
            select: { id: true, name: true },
          })
        : [];
    const stageMap = new Map(stages.map((s) => [s.id, s.name]));
    return tasks.map((t) => ({
      id: t.id,
      number: t.number,
      title: t.title,
      statusName: stageMap.get(t.stageId) ?? null,
      closed: t.systemState === 'closed',
      confidential: t.confidential,
    }));
  }

  async isPublicToProject(taskId: string): Promise<boolean> {
    if (!this.prisma) return false;
    const row = await this.prisma.task.findUnique({
      where: { id: taskId },
      select: { confidential: true, deletedAt: true, typeId: true },
    });
    if (!row || row.deletedAt !== null || row.confidential) return false;
    if (!this.catalog?.restrictedTaskTypeIds) return false;
    const restricted = await this.catalog.restrictedTaskTypeIds();
    return !restricted.includes(row.typeId);
  }

  /**
   * Батчево определяет задачи, которые нельзя показывать не-участникам в
   * «Ленте» и «Витрине» проекта: конфиденциальные, удалённые/отсутствующие,
   * задачи секретных проектов и задачи ограниченных типов (`restricted`, #1711).
   */
  async nonPublicTaskIds(taskIds: readonly string[]): Promise<Set<string>> {
    const unique = [...new Set(taskIds)];
    if (unique.length === 0) return new Set();
    const denied = await this.confidentialTaskIds(unique);
    const remaining = unique.filter((id) => !denied.has(id));
    if (remaining.length === 0) return denied;
    // Fail-closed: без Prisma или каталога ограниченных типов считаем задачи непубличными.
    if (!this.prisma || !this.catalog?.restrictedTaskTypeIds) {
      return new Set(unique);
    }
    const [restricted, rows] = await Promise.all([
      this.catalog.restrictedTaskTypeIds(),
      this.prisma.task.findMany({
        where: { id: { in: remaining }, deletedAt: null },
        select: { id: true, typeId: true, confidential: true },
      }),
    ]);
    const restrictedSet = new Set(restricted);
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const id of remaining) {
      const row = byId.get(id);
      if (!row || row.confidential || restrictedSet.has(row.typeId)) denied.add(id);
    }
    return denied;
  }

  async canJoinQuietly(
    taskId: string,
    actor: { id: string; permissions: readonly string[] },
    expectedProjectId?: string,
  ): Promise<boolean> {
    if (!this.prisma) return false;
    if (this.flags && !(await this.flags.isEnabled('tasks'))) return false;
    if (expectedProjectId !== undefined && !this.catalog?.restrictedTaskTypeIds) return false;
    const viewer = await this.viewers.resolve(actor);
    // Временные ветки видимости (`deciderTaskIds`, `pressTaskIds`) не дают права
    // навсегда записаться в наблюдатели задачи (#1961, защита от эскалации).
    const permanentViewer = { ...viewer, deciderTaskIds: [], pressTaskIds: [] };
    if (!(await this.reads.isVisible(taskId, visibleTasksWhere(permanentViewer, 'all')))) {
      return false;
    }
    const restrictedTypeIds =
      expectedProjectId !== undefined && this.catalog?.restrictedTaskTypeIds
        ? new Set(await this.catalog.restrictedTaskTypeIds())
        : new Set(viewer.restrictedTypeIds ?? []);
    return canJoinTaskAsObserver(
      this.prisma,
      taskId,
      actor,
      restrictedTypeIds,
      expectedProjectId,
      this.projects,
      this.catalog,
    );
  }

  async joinAsObserver(
    taskId: string,
    actor: { id: string; permissions: readonly string[] },
    expectedProjectId?: string,
  ): Promise<'joined' | 'already_member' | 'forbidden'> {
    if (!this.prisma) return 'forbidden';
    if (this.flags && !(await this.flags.isEnabled('tasks'))) return 'forbidden';
    if (expectedProjectId !== undefined && !this.catalog?.restrictedTaskTypeIds) return 'forbidden';
    const viewer = await this.viewers.resolve(actor);
    // Временные ветки (`deciderTaskIds`, `pressTaskIds`) не допускаются к `/join` (#1961).
    const permanentViewer = { ...viewer, deciderTaskIds: [], pressTaskIds: [] };
    if (!(await this.reads.isVisible(taskId, visibleTasksWhere(permanentViewer, 'all')))) {
      return 'forbidden';
    }
    // В «Ленте» проекта (`expectedProjectId` задан) режем все restricted-типы (#1711).
    // В тихом чате (#1961) режем все restricted-типы, к которым у актора нет допуска ролью/админом.
    const restrictedTypeIds =
      expectedProjectId !== undefined && this.catalog?.restrictedTaskTypeIds
        ? new Set(await this.catalog.restrictedTaskTypeIds())
        : new Set(viewer.restrictedTypeIds ?? []);
    // Блокируем проект и строку задачи `FOR UPDATE` (защита от TOCTOU при смене конфиденциальности/типа/проекта, #456, #1711, W3-06).
    return this.prisma.$transaction((tx) =>
      joinTaskAsObserverTx(
        tx,
        this.eventBus,
        taskId,
        actor,
        restrictedTypeIds,
        expectedProjectId,
        this.projects,
        this.catalog,
      ),
    );
  }

  /** Идентификаторы файлов с активной привязкой к живым задачам (`detached_at IS NULL`, #495). */
  liveAttachmentFileIds(fileIds: readonly string[], tx?: TransactionClient): Promise<Set<string>> {
    if (!this.attachments || fileIds.length === 0) return Promise.resolve(new Set());
    return this.attachments.findLiveFileIds(fileIds, tx);
  }
}
