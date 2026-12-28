/* eslint-disable nodus-internal/max-lines-warn -- сервис связей задач: список, add/remove под графовым локом и права (#1965, #1961) */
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
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import {
  actorRoles,
  audienceIds,
  buildTaskAccessOptions,
  taskAccess,
} from '../access/task-access.js';
import { TaskProjectRights } from '../access/task-project-rights.js';
import { visibleTasksWhere } from '../access/task-visibility.js';
import { filterActiveTaskAudience } from '../tasks/task-project-move.guard.js';
import { TasksQueryService } from '../tasks/tasks-query.service.js';
import { TasksRepository } from '../tasks/tasks.repository.js';
import { loadVisibleTaskInTx, runRetryableTx } from '../time/task-timer-stop.helper.js';
import { hydrateTaskRelations } from './relations-hydrate.helper.js';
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
    @Optional() @Inject(PROCESS_CATALOG_READER) private readonly catalog?: ProcessCatalogReader,
    @Optional() @Inject(USER_PROFILE_READER) private readonly profiles?: UserProfileReader,
  ) {}

  async list(user: AuthUser, taskId: string): Promise<Paginated<TaskRelation>> {
    await this.query.visibleRow(user, taskId);
    const visible = visibleTasksWhere(await this.query.viewer(user), 'all');
    const [out, inc] = await Promise.all([
      this.repo.listOutgoing(taskId, visible),
      this.repo.listIncoming(taskId, visible),
    ]);
    const items = await hydrateTaskRelations(out, inc, this.catalog, this.profiles);
    return { items, nextCursor: null };
  }

  /**
   * Добавление связи между двумя задачами (#1965):
   * - для перекрёстных ссылок (`relates`, `duplicates`) достаточно `canEdit` на текущей
   *   задаче и видимости второй задачи (решение владельца 28.12.2026);
   * - для ориентированных зависимостей (`blocks`, `precedes`) требуется `canEdit` на обеих
   *   сторонах и проверяется ацикличность под `lockRelationsGraph`.
   */
  async add(
    user: AuthUser,
    taskId: string,
    body: TaskRelationCreateBody,
  ): Promise<Paginated<TaskRelation>> {
    if (body.toTaskId === taskId) throw DomainException.conflict('Task cannot relate to itself');
    const orderKind = isOrderRelationKind(body.kind);
    const viewer =
      typeof this.query.viewer === 'function' ? await this.query.viewer(user) : undefined;
    const row = await this.query.visibleRow(user, taskId, undefined, viewer);
    if (!(await this.canEditTask(user, row, undefined, viewer))) {
      throw DomainException.forbidden('Relation change not allowed');
    }
    const other = await this.query.visibleRow(user, body.toTaskId, undefined, viewer);
    if (orderKind && !(await this.canEditTask(user, other, undefined, viewer))) {
      throw DomainException.forbidden('Relation change not allowed');
    }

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
      if (!(await this.canEditTask(user, freshRow, tx, viewer))) {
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
      if (orderKind && !(await this.canEditTask(user, freshOther, tx, viewer))) {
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
      await this.emit(tx, user.id, freshRow, {
        action: 'added',
        kind: body.kind,
        direction: 'out',
        relatedTaskId: freshOther.id,
        relatedTaskNumber: freshOther.number,
      });
      await this.emit(tx, user.id, freshOther, {
        action: 'added',
        kind: body.kind,
        direction: 'in',
        relatedTaskId: freshRow.id,
        relatedTaskNumber: freshRow.number,
      });
    });
    return this.list(user, taskId);
  }

  /**
   * Снятие связи задачи: проверяет `canEdit` текущей задачи (с учётом руководства проекта)
   * и видимость живой второй стороны под `FOR UPDATE` (скрытая вторая сторона → 404).
   */
  async remove(user: AuthUser, taskId: string, relationId: string): Promise<void> {
    const viewer =
      typeof this.query.viewer === 'function' ? await this.query.viewer(user) : undefined;
    const row = await this.query.visibleRow(user, taskId, undefined, viewer);
    if (!(await this.canEditTask(user, row, undefined, viewer))) {
      throw DomainException.forbidden('Relation change not allowed');
    }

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
        if (!(await this.canEditTask(user, freshRow, tx, viewer))) {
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
        const kind = (found.kind ?? 'relates') as TaskRelationKind;
        // Для ориентированных зависимостей (`blocks`/`precedes`) удаление требует `canEdit`
        // на обеих живых сторонах — симметрично `add` (защита W3-23, #1965).
        if (
          freshOther &&
          isOrderRelationKind(kind) &&
          !(await this.canEditTask(user, freshOther, tx))
        ) {
          throw DomainException.forbidden('Relation change not allowed');
        }
        const removed = await this.repo.removeOfTask(tx, relationId, taskId);
        if (!removed) throw DomainException.notFound('Relation not found');
        const isFrom = found.fromTaskId === taskId;
        await this.emit(tx, user.id, freshRow, {
          action: 'removed',
          kind,
          direction: isFrom ? 'out' : 'in',
          relatedTaskId: otherId,
          ...(freshOther ? { relatedTaskNumber: freshOther.number } : {}),
        });
        if (freshOther) {
          await this.emit(tx, user.id, freshOther, {
            action: 'removed',
            kind,
            direction: isFrom ? 'in' : 'out',
            relatedTaskId: freshRow.id,
            relatedTaskNumber: freshRow.number,
          });
        }
        return;
      }

      const removed = await this.repo.removeOfTask(tx, relationId, taskId);
      if (!removed) throw DomainException.notFound('Relation not found');
      const isFrom = removed.fromTaskId === taskId;
      const otherId = isFrom ? removed.toTaskId : removed.fromTaskId;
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
      const kind = (removed.kind ?? 'relates') as TaskRelationKind;
      if (
        visibleOther &&
        isOrderRelationKind(kind) &&
        !(await this.canEditTask(user, visibleOther, tx))
      ) {
        throw DomainException.forbidden('Relation change not allowed');
      }
      await this.emit(tx, user.id, row, {
        action: 'removed',
        kind,
        direction: isFrom ? 'out' : 'in',
        relatedTaskId: otherId,
        ...(visibleOther ? { relatedTaskNumber: visibleOther.number } : {}),
      });
      if (visibleOther) {
        await this.emit(tx, user.id, visibleOther, {
          action: 'removed',
          kind,
          direction: isFrom ? 'in' : 'out',
          relatedTaskId: row.id,
          relatedTaskNumber: row.number,
        });
      }
    });
  }

  /** Проверяет право менять связи задачи (с учётом `systemState`, `confidential`,
   *  прав отдела и закрытого проекта): постановщик, ответственный, соисполнитель,
   *  руководство проекта или `task.manage_any`; в закрытой задаче без прав — 403 (#1961). */
  private async canEditTask(
    user: AuthUser,
    row: {
      creatorId: string;
      assigneeId: string;
      projectId?: string | null;
      systemState?: string;
      confidential?: boolean;
      typeId?: string | null;
      participants: readonly { userId: string; role: string }[];
    },
    tx?: TransactionClient,
    viewer?: { departmentPeerIds?: readonly string[]; restrictedTypeIds?: readonly string[] },
  ): Promise<boolean> {
    const baseRoles = actorRoles(row, user.id);
    const roles = this.projectRights
      ? await this.projectRights.supplement(baseRoles, user.id, row.projectId ?? null, tx)
      : baseRoles;
    const opts =
      typeof this.projectRights?.accessOptions === 'function'
        ? await this.projectRights.accessOptions(user, row, viewer, tx)
        : buildTaskAccessOptions(row, viewer);
    const access = taskAccess(roles, user.permissions, opts);
    return access.canEdit || access.canEditCustomFields;
  }

  private async emit(
    tx: TransactionClient,
    actorId: string,
    row: RosterRow,
    detail: {
      action: 'added' | 'removed';
      kind: TaskRelationKind;
      direction: 'out' | 'in';
      relatedTaskId: string;
      relatedTaskNumber?: number;
    },
  ) {
    const audience = await filterActiveTaskAudience(this.projects, row, audienceIds(row), tx);
    return this.eventBus.emit(
      tx,
      TASK_EVENTS.RELATION_CHANGED,
      { taskId: row.id, number: row.number, audience, ...detail },
      { actorId, aggregateType: 'task', aggregateId: row.id },
    );
  }
}
