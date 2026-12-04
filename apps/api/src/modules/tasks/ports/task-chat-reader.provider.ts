import { Injectable } from '@nestjs/common';
import type { TaskRef } from '@nodus/contracts';

import { actorRoles, taskAccess } from '../access/task-access.js';
import { TaskDecidersRepository } from '../access/task-deciders.repository.js';
import { TaskDeciders } from '../access/task-deciders.service.js';
import { ViewerResolver, visibleTasksWhere } from '../access/task-visibility.js';
import { TasksQueryRepository } from '../tasks/tasks-query.repository.js';
import type { TaskChatReader, TaskChatRoster } from './task-chat-reader.port.js';

/** Реализация read-порта задач для чата (таблицы задач — через репозиторий
 *  чтений модуля, наружу — только интерфейс порта). */
@Injectable()
export class TaskChatReaderProvider implements TaskChatReader {
  constructor(
    private readonly reads: TasksQueryRepository,
    private readonly deciderTasks: TaskDecidersRepository,
    private readonly viewers: ViewerResolver,
    private readonly deciders: TaskDeciders,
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
    return {
      creatorId: task.creatorId,
      members: [...members].map(([userId, muted]) => ({ userId, muted })),
    };
  }

  refs(taskIds: string[]): Promise<TaskRef[]> {
    if (taskIds.length === 0) return Promise.resolve([]);
    return this.reads.findRefs(taskIds);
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
}
