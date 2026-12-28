import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  TASK_EVENTS,
  type AuthUser,
  type ChecklistItem,
  type ChecklistItemCreateBody,
  type ChecklistItemUpdateBody,
} from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  actorRoles,
  audienceIds,
  buildTaskAccessOptions,
  taskAccess,
} from '../access/task-access.js';
import { TaskProjectRights } from '../access/task-project-rights.js';
import { filterActiveTaskAudience } from '../tasks/task-project-move.guard.js';
import { TasksQueryService } from '../tasks/tasks-query.service.js';
import { TasksRepository } from '../tasks/tasks.repository.js';
import { ChecklistRepository } from './checklist.repository.js';

/**
 * Чек-лист задачи: правка состава — canEdit, отметка — canCheck
 * (соисполнители тоже). checklistDone/Total денормализуются в той же tx
 * (гейт checklist_complete и счётчики карточек).
 */
@Injectable()
export class ChecklistService {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly query: TasksQueryService,
    private readonly repo: ChecklistRepository,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
    @Optional() private readonly projectRights?: TaskProjectRights,
    @Optional() private readonly tasksRepo?: TasksRepository,
  ) {}

  private async access(user: AuthUser, taskId: string) {
    const viewer =
      typeof this.query.viewer === 'function' ? await this.query.viewer(user) : undefined;
    const row = await this.query.visibleRow(user, taskId, undefined, viewer);
    const baseRoles = actorRoles(row, user.id);
    const roles = this.projectRights
      ? await this.projectRights.supplement(baseRoles, user.id, row.projectId)
      : baseRoles;
    const opts =
      typeof this.projectRights?.accessOptions === 'function'
        ? await this.projectRights.accessOptions(user, row, viewer)
        : buildTaskAccessOptions(row, viewer);
    return {
      row,
      access: taskAccess(roles, user.permissions, opts),
    };
  }

  async add(user: AuthUser, taskId: string, body: ChecklistItemCreateBody): Promise<ChecklistItem> {
    const { row, access } = await this.access(user, taskId);
    if (!access.canEditChecklist) throw DomainException.forbidden('Checklist edit not allowed');
    return this.txRunner.run(async (tx) => {
      // Блокируем задачу до чтения последнего ключа и пересчёта счётчиков (#1448).
      await this.repo.lockTask(tx, taskId);
      const item = await this.repo.append(tx, taskId, body.text);
      await this.recount(tx, user.id, row);
      return { id: item.id, text: item.text, done: item.done };
    });
  }

  async update(
    user: AuthUser,
    taskId: string,
    itemId: string,
    body: ChecklistItemUpdateBody,
  ): Promise<ChecklistItem> {
    const { row, access } = await this.access(user, taskId);
    const editsText = body.text !== undefined || body.index !== undefined;
    if ((editsText && !access.canEditChecklist) || (body.done !== undefined && !access.canCheck)) {
      throw DomainException.forbidden('Checklist change not allowed');
    }
    return this.txRunner.run(async (tx) => {
      await this.repo.lockTask(tx, taskId);
      const found = await this.repo.findInTask(tx, taskId, itemId);
      if (!found) throw DomainException.notFound('Checklist item not found');
      const sortOrder =
        body.index !== undefined
          ? await this.repo.keyAt(tx, taskId, itemId, body.index)
          : undefined;
      const item = await this.repo.update(tx, itemId, {
        ...(body.text !== undefined ? { text: body.text } : {}),
        ...(sortOrder ? { sortOrder } : {}),
        ...(body.done !== undefined
          ? {
              done: body.done,
              doneBy: body.done ? user.id : null,
              doneAt: body.done ? new Date() : null,
            }
          : {}),
      });
      await this.recount(tx, user.id, row);
      return { id: item.id, text: item.text, done: item.done };
    });
  }

  async remove(user: AuthUser, taskId: string, itemId: string): Promise<void> {
    const { row, access } = await this.access(user, taskId);
    if (!access.canEditChecklist) throw DomainException.forbidden('Checklist edit not allowed');
    await this.txRunner.run(async (tx) => {
      await this.repo.lockTask(tx, taskId);
      const count = await this.repo.removeFromTask(tx, taskId, itemId);
      if (count === 0) throw DomainException.notFound('Checklist item not found');
      await this.recount(tx, user.id, row);
    });
  }

  private async recount(
    tx: TransactionClient,
    actorId: string,
    row: {
      id: string;
      number: number;
      projectId: string | null;
      systemState: string;
      creatorId: string;
      assigneeId: string;
      participants: { userId: string; role: string }[];
    },
  ): Promise<void> {
    const { total, done } = await this.repo.recount(tx, row.id);
    // Считаем аудиторию события по свежей строке задачи из текущей транзакции под `FOR UPDATE`.
    let target = row;
    if (this.tasksRepo && typeof this.tasksRepo.findLiveRoster === 'function') {
      const fresh = await this.tasksRepo.findLiveRoster(row.id, tx);
      if (!fresh) throw DomainException.notFound('Task not found');
      target = fresh;
    }
    const audience = await filterActiveTaskAudience(this.projects, target, audienceIds(target), tx);
    await this.eventBus.emit(
      tx,
      TASK_EVENTS.CHECKLIST_CHANGED,
      { taskId: target.id, number: target.number, audience, done, total },
      { actorId, aggregateType: 'task', aggregateId: target.id },
    );
  }
}
