import { Inject, Injectable, Optional } from '@nestjs/common';
import { TASK_EVENTS, type TaskRef } from '@nodus/contracts';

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
import { actorRoles, taskAccess } from '../access/task-access.js';
import { TaskDecidersRepository } from '../access/task-deciders.repository.js';
import { TaskDeciders } from '../access/task-deciders.service.js';
import { ViewerResolver, visibleTasksWhere } from '../access/task-visibility.js';
import { TaskAttachmentsRepository } from '../attachments/task-attachments.repository.js';
import { loadSecretProjectIdsFailClosed } from '../attachments/task-attachments-privacy.helper.js';
import { filterSecretProjectAudience } from '../tasks/task-project-move.guard.js';
import { TasksQueryRepository } from '../tasks/tasks-query.repository.js';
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
    // Внешние наблюдатели, оставшиеся после переноса задачи в секретный проект,
    // не должны попадать в беседу задачи и видеть системные строки (#1676).
    if (this.projects && task.projectId) {
      userIds = await filterSecretProjectAudience(this.projects, task.projectId, userIds);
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
    const viewer = await this.viewers.resolve(user);
    return this.reads.isVisible(taskId, visibleTasksWhere(viewer, 'all'));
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

  /** Вправе ли пользователь добавлять наблюдателей в задачу (#440): видимость
   *  задачи + матрица прав `canManageParticipants` (постановщик, ответственный,
   *  `task.manage_any`). */
  async canInviteObservers(
    taskId: string,
    user: { id: string; permissions: readonly string[] },
  ): Promise<boolean> {
    const viewer = await this.viewers.resolve(user);
    if (!(await this.reads.isVisible(taskId, visibleTasksWhere(viewer, 'all')))) return false;
    const task = await this.reads.findLiveRoster(taskId);
    if (!task) return false;
    return taskAccess(actorRoles(task, user.id), user.permissions).canManageParticipants;
  }

  /**
   * Возвращает id конфиденциальных, удалённых, отсутствующих задач ИЛИ задач секретных проектов
   * из пачки (fail-closed, ADR-0050, #1251, #1264, #1709).
   */
  async confidentialTaskIds(
    taskIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Set<string>> {
    const unique = [...new Set(taskIds)];
    if (unique.length === 0) return new Set();
    if (typeof this.reads.findNonConfidentialWithProject !== 'function') {
      return tx
        ? this.reads.findConfidentialIds(unique, tx)
        : this.reads.findConfidentialIds(unique);
    }
    const nonConf = await this.reads.findNonConfidentialWithProject(unique, tx);
    const secretProjectIds = await loadSecretProjectIdsFailClosed(
      this.projects,
      nonConf.map((row) => row.projectId),
      tx,
    );
    const allowedIds = new Set(
      nonConf
        .filter((row) => row.projectId === null || !secretProjectIds.has(row.projectId))
        .map((row) => row.id),
    );
    return new Set(unique.filter((id) => !allowedIds.has(id)));
  }

  /** Возвращает id мягко удалённых или отсутствующих задач из пачки (#1264). */
  deletedTaskIds(taskIds: readonly string[]): Promise<Set<string>> {
    return this.reads.findDeletedIds(taskIds);
  }

  async projectIdAndClosed(
    taskId: string,
  ): Promise<{ projectId: string | null; closed: boolean } | null> {
    if (!this.prisma) return null;
    const row = await this.prisma.task.findUnique({
      where: { id: taskId },
      select: { projectId: true, systemState: true, deletedAt: true },
    });
    if (!row) return null;
    return {
      projectId: row.projectId,
      closed: row.deletedAt !== null || row.systemState === 'closed',
    };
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

  async joinAsObserver(
    taskId: string,
    actor: { id: string; permissions: readonly string[] },
  ): Promise<'joined' | 'already_member' | 'forbidden'> {
    if (!this.prisma) return 'forbidden';
    if (this.flags && !(await this.flags.isEnabled('tasks'))) return 'forbidden';
    const viewer = await this.viewers.resolve(actor);
    const visible = await this.reads.isVisible(taskId, visibleTasksWhere(viewer, 'all'));
    if (!visible) return 'forbidden';
    // Блокируем строку задачи `FOR UPDATE`, чтобы исключить TOCTOU при параллельном
    // включении `confidential`, закрытии или удалении задачи (#456).
    return this.prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<
        {
          creator_id: string;
          assignee_id: string;
          confidential: boolean;
          system_state: string;
          deleted_at: Date | null;
        }[]
      >(Prisma.sql`
        SELECT creator_id, assignee_id, confidential, system_state, deleted_at
        FROM tasks WHERE id = ${taskId}::uuid FOR UPDATE
      `);
      if (!locked || locked.deleted_at !== null || locked.confidential) return 'forbidden';
      const existing = await tx.taskParticipant.findUnique({
        where: { taskId_userId: { taskId, userId: actor.id } },
        select: { userId: true },
      });
      if (locked.creator_id === actor.id || locked.assignee_id === actor.id || existing) {
        return 'already_member';
      }
      if (locked.system_state === 'closed') return 'forbidden';
      await tx.taskParticipant.upsert({
        where: { taskId_userId: { taskId, userId: actor.id } },
        create: { taskId, userId: actor.id, role: 'observer', muted: false },
        update: {},
      });
      if (this.eventBus) {
        await this.eventBus.emit(
          tx,
          TASK_EVENTS.PARTICIPANTS_CHANGED,
          { taskId, addedUserIds: [actor.id], removedUserIds: [] },
          { actorId: actor.id, aggregateType: 'task', aggregateId: taskId },
        );
      }
      return 'joined';
    });
  }

  /** Идентификаторы файлов с активной привязкой к живым задачам (`detached_at IS NULL`, #495). */
  liveAttachmentFileIds(fileIds: readonly string[], tx?: TransactionClient): Promise<Set<string>> {
    if (!this.attachments || fileIds.length === 0) return Promise.resolve(new Set());
    return this.attachments.findLiveFileIds(fileIds, tx);
  }
}
