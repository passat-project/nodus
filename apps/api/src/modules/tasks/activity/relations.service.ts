import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  TASK_EVENTS,
  type AuthUser,
  type Paginated,
  type TaskRelation,
  type TaskRelationCreateBody,
  type TaskRelationKind,
} from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { actorRoles, audienceIds, taskAccess } from '../access/task-access.js';
import { TaskProjectRights } from '../access/task-project-rights.js';
import { visibleTasksWhere } from '../access/task-visibility.js';
import { filterActiveTaskAudience } from '../tasks/task-project-move.guard.js';
import { TasksQueryService } from '../tasks/tasks-query.service.js';
import { TasksRepository } from '../tasks/tasks.repository.js';
import { loadVisibleTaskInTx, runRetryableTx } from '../time/task-timer-stop.helper.js';
import { RelationsRepository } from './relations.repository.js';

interface RosterRow {
  id: string;
  number: number;
  projectId: string | null;
  systemState: string;
  creatorId: string;
  assigneeId: string;
  participants: readonly { userId: string; role: string }[];
}

/** Проверяет, относится ли тип связи к ориентированному порядку (`blocks`/`precedes`). */
function isOrderRelationKind(kind: TaskRelationKind): boolean {
  return kind === 'blocks' || kind === 'precedes';
}

/**
 * Связи задач: видны только связи с задачами, видимыми смотрящему.
 * Связь меняет обе карточки — `task.relation_changed` уходит по каждой стороне
 * со своей актуальной аудиторией; для `blocks`/`precedes` гарантируется ацикличность.
 */
@Injectable()
export class RelationsService {
  constructor(
    private readonly repo: RelationsRepository,
    private readonly tasksRepo: TasksRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly query: TasksQueryService,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
    @Optional() private readonly projectRights?: TaskProjectRights,
  ) {}

  async list(user: AuthUser, taskId: string): Promise<Paginated<TaskRelation>> {
    await this.query.visibleRow(user, taskId);
    const visible = visibleTasksWhere(await this.query.viewer(user), 'all');
    const [out, inc] = await Promise.all([
      this.repo.listOutgoing(taskId, visible),
      this.repo.listIncoming(taskId, visible),
    ]);
    return {
      items: [
        ...out.map((r) => ({
          id: r.id,
          kind: r.kind as TaskRelationKind,
          task: r.toTask,
          direction: 'out' as const,
        })),
        ...inc.map((r) => ({
          id: r.id,
          kind: r.kind as TaskRelationKind,
          task: r.fromTask,
          direction: 'in' as const,
        })),
      ],
      nextCursor: null,
    };
  }

  /**
   * Добавление связи между двумя задачами: проверяет видимость и `canEdit`
   * (с учётом руководства проекта) на обеих сторонах до и под `FOR UPDATE` в `id ASC`,
   * запрещает циклы `blocks`/`precedes` и не эмитит события при дубле.
   */
  async add(
    user: AuthUser,
    taskId: string,
    body: TaskRelationCreateBody,
  ): Promise<Paginated<TaskRelation>> {
    if (body.toTaskId === taskId) throw DomainException.conflict('Task cannot relate to itself');
    const row = await this.query.visibleRow(user, taskId);
    if (!(await this.canEditTask(user, row))) {
      throw DomainException.forbidden('Relation change not allowed');
    }
    const other = await this.query.visibleRow(user, body.toTaskId);
    if (!(await this.canEditTask(user, other))) {
      throw DomainException.forbidden('Relation change not allowed');
    }
    const viewer =
      typeof this.query.viewer === 'function' ? await this.query.viewer(user) : undefined;
    const orderKind = isOrderRelationKind(body.kind);

    await runRetryableTx(this.txRunner, async (tx) => {
      if (orderKind && typeof this.repo.lockRelationsGraph === 'function') {
        await this.repo.lockRelationsGraph(tx);
      }
      if (typeof this.tasksRepo.lockMany === 'function') {
        await this.tasksRepo.lockMany(tx, [taskId, body.toTaskId]);
      }
      const freshRow = await loadVisibleTaskInTx(
        tx,
        { tasks: this.tasksRepo, query: this.query, projects: this.projects },
        user,
        taskId,
        viewer,
      );
      if (!freshRow) throw DomainException.notFound('Task not found');
      if (!(await this.canEditTask(user, freshRow, tx))) {
        throw DomainException.forbidden('Relation change not allowed');
      }
      const freshOther = await loadVisibleTaskInTx(
        tx,
        { tasks: this.tasksRepo, query: this.query, projects: this.projects },
        user,
        body.toTaskId,
        viewer,
      );
      if (!freshOther) throw DomainException.notFound('Task not found');
      if (!(await this.canEditTask(user, freshOther, tx))) {
        throw DomainException.forbidden('Relation change not allowed');
      }
      if (orderKind && typeof this.repo.reachesByOrderKinds === 'function') {
        if (await this.repo.reachesByOrderKinds(tx, body.toTaskId, taskId)) {
          throw DomainException.conflict('Task relation would create a cycle');
        }
      }
      const created = await this.repo.ensure(tx, {
        fromTaskId: taskId,
        toTaskId: body.toTaskId,
        kind: body.kind,
        createdBy: user.id,
      });
      if (!created) return;
      await this.emit(tx, user.id, freshRow);
      await this.emit(tx, user.id, freshOther);
    });
    return this.list(user, taskId);
  }

  /**
   * Снятие связи задачи: проверяет `canEdit` текущей задачи (с учётом руководства проекта)
   * и видимость живой второй стороны под `FOR UPDATE` (скрытая вторая сторона → 404).
   */
  async remove(user: AuthUser, taskId: string, relationId: string): Promise<void> {
    const row = await this.query.visibleRow(user, taskId);
    if (!(await this.canEditTask(user, row))) {
      throw DomainException.forbidden('Relation change not allowed');
    }
    const viewer =
      typeof this.query.viewer === 'function' ? await this.query.viewer(user) : undefined;

    await runRetryableTx(this.txRunner, async (tx) => {
      if (typeof this.repo.findOfTask === 'function') {
        const found = await this.repo.findOfTask(tx, relationId, taskId);
        if (!found) throw DomainException.notFound('Relation not found');
        const otherId = found.fromTaskId === taskId ? found.toTaskId : found.fromTaskId;
        if (typeof this.tasksRepo.lockMany === 'function') {
          await this.tasksRepo.lockMany(tx, [taskId, otherId]);
        }
        const freshRow = await loadVisibleTaskInTx(
          tx,
          { tasks: this.tasksRepo, query: this.query, projects: this.projects },
          user,
          taskId,
          viewer,
        );
        if (!freshRow) throw DomainException.notFound('Task not found');
        if (!(await this.canEditTask(user, freshRow, tx))) {
          throw DomainException.forbidden('Relation change not allowed');
        }
        const otherLive = await this.tasksRepo.findLiveRoster(otherId, tx);
        let freshOther: RosterRow | null = null;
        if (otherLive) {
          freshOther = await loadVisibleTaskInTx(
            tx,
            { tasks: this.tasksRepo, query: this.query, projects: this.projects },
            user,
            otherId,
            viewer,
          );
          if (!freshOther) throw DomainException.notFound('Relation not found');
        }
        const removed = await this.repo.removeOfTask(tx, relationId, taskId);
        if (!removed) throw DomainException.notFound('Relation not found');
        await this.emit(tx, user.id, freshRow);
        if (freshOther) await this.emit(tx, user.id, freshOther);
        return;
      }

      const removed = await this.repo.removeOfTask(tx, relationId, taskId);
      if (!removed) throw DomainException.notFound('Relation not found');
      const otherId = removed.fromTaskId === taskId ? removed.toTaskId : removed.fromTaskId;
      const otherLive = await this.tasksRepo.findLiveRoster(otherId, tx);
      let visibleOther: RosterRow | null = null;
      if (otherLive) {
        visibleOther = await loadVisibleTaskInTx(
          tx,
          { tasks: this.tasksRepo, query: this.query, projects: this.projects },
          user,
          otherId,
          viewer,
        );
        if (!visibleOther) throw DomainException.notFound('Relation not found');
      }
      await this.emit(tx, user.id, row);
      if (visibleOther) await this.emit(tx, user.id, visibleOther);
    });
  }

  /** Проверяет `canEdit` задачи с учётом прав руководства проекта (`TaskProjectRights`). */
  private async canEditTask(
    user: AuthUser,
    row: {
      creatorId: string;
      assigneeId: string;
      projectId?: string | null;
      participants: readonly { userId: string; role: string }[];
    },
    tx?: TransactionClient,
  ): Promise<boolean> {
    const baseRoles = actorRoles(row, user.id);
    const roles = this.projectRights
      ? await this.projectRights.supplement(baseRoles, user.id, row.projectId ?? null, tx)
      : baseRoles;
    return taskAccess(roles, user.permissions).canEdit;
  }

  private async emit(tx: TransactionClient, actorId: string, row: RosterRow) {
    const audience = await filterActiveTaskAudience(this.projects, row, audienceIds(row), tx);
    return this.eventBus.emit(
      tx,
      TASK_EVENTS.RELATION_CHANGED,
      { taskId: row.id, number: row.number, audience },
      { actorId, aggregateType: 'task', aggregateId: row.id },
    );
  }
}
