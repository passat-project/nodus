import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  PROJECT_EVENTS,
  TASK_EVENTS,
  type DomainEvent,
  type DomainEventHandler,
  type ProjectParticipantsChangedPayload,
  type ProjectRosterSyncedPayload,
  type ProjectUpdatedPayload,
  type TaskUpdatedPayload,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { actorRoles } from '../access/task-access.js';
import { isProjectSecretFailClosed } from '../attachments/task-attachments-privacy.helper.js';
import { ALL_PROJECT_ROLES } from '../tasks/task-project-move.guard.js';
import { TasksRepository } from '../tasks/tasks.repository.js';
import { runRetryableTx, stopOpenTimersForTaskUsers } from '../time/task-timer-stop.helper.js';
import { TimeEntriesRepository } from '../time/time-entries.repository.js';

/**
 * Обработчик отзыва доступа для открытых таймеров задач:
 * - `project.participants_changed` / `project.roster_synced` — проверяет открытые таймеры
 *   затронутых пользователей на задачах проекта;
 * - `project.updated` (`fields.includes('visibility')`) — проверяет все открытые таймеры
 *   на задачах проекта после перевода проекта в закрытый;
 * - `task.updated` (`fields` содержит `projectId` или `confidential`) — проверяет все
 *   открытые таймеры на задаче после смены проекта или включения конфиденциальности.
 * Закрывает таймеры пользователей, потерявших доступ, с начислением реально отработанных
 * минут и обезличенным `task.timer_stopped` (`hidden: true`, без `taskId`/`number`).
 */
@Injectable()
export class TaskAccessTimerHandler implements DomainEventHandler<Record<string, unknown>> {
  static readonly eventTypes = [
    PROJECT_EVENTS.PARTICIPANTS_CHANGED,
    PROJECT_EVENTS.ROSTER_SYNCED,
    PROJECT_EVENTS.UPDATED,
    TASK_EVENTS.UPDATED,
  ] as const;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly timeEntries: TimeEntriesRepository,
    private readonly tasksRepo: TasksRepository,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
  ) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const actorId = event.actorId ?? null;

    if (
      event.type === PROJECT_EVENTS.PARTICIPANTS_CHANGED ||
      event.type === PROJECT_EVENTS.ROSTER_SYNCED
    ) {
      const payload = event.payload as unknown as
        ProjectParticipantsChangedPayload | ProjectRosterSyncedPayload;
      const projectId = typeof payload?.projectId === 'string' ? payload.projectId : null;
      const changedUserIds = Array.isArray(payload?.changedUserIds)
        ? payload.changedUserIds.filter((id): id is string => typeof id === 'string')
        : [];
      if (!projectId || changedUserIds.length === 0) return;
      const timers = await this.timeEntries.findOpenTimersByProject(projectId, changedUserIds);
      await this.reconcileTimersByTask(timers, actorId);
      return;
    }

    if (event.type === PROJECT_EVENTS.UPDATED) {
      const payload = event.payload as unknown as ProjectUpdatedPayload;
      const projectId = typeof payload?.projectId === 'string' ? payload.projectId : null;
      const fields = Array.isArray(payload?.fields) ? payload.fields : [];
      if (!projectId || !fields.includes('visibility')) return;
      const timers = await this.timeEntries.findOpenTimersByProject(projectId);
      await this.reconcileTimersByTask(timers, actorId);
      return;
    }

    if (event.type === TASK_EVENTS.UPDATED) {
      const payload = event.payload as unknown as TaskUpdatedPayload;
      const taskId = typeof payload?.taskId === 'string' ? payload.taskId : null;
      const fields = Array.isArray(payload?.fields) ? payload.fields : [];
      if (!taskId || (!fields.includes('projectId') && !fields.includes('confidential'))) return;
      const timers = await this.timeEntries.findOpenTimersByTask(taskId);
      await this.reconcileTimersByTask(timers, actorId);
    }
  }

  /** Группирует открытые таймеры по `taskId` в детерминированном порядке и сверяет доступ. */
  private async reconcileTimersByTask(
    timers: readonly { taskId: string | null; userId: string }[],
    actorId: string | null,
  ): Promise<void> {
    if (timers.length === 0) return;
    const byTask = new Map<string, Set<string>>();
    for (const timer of timers) {
      if (!timer.taskId) continue;
      let users = byTask.get(timer.taskId);
      if (!users) {
        users = new Set<string>();
        byTask.set(timer.taskId, users);
      }
      users.add(timer.userId);
    }
    const taskIds = [...byTask.keys()].sort();
    for (const taskId of taskIds) {
      await this.reconcileTaskTimers(taskId, [...byTask.get(taskId)!], actorId);
    }
  }

  /** Под `FOR UPDATE` строки задачи проверяет потерю доступа и закрывает таймеры лишённых доступа. */
  private async reconcileTaskTimers(
    taskId: string,
    candidateUserIds: readonly string[],
    actorId: string | null,
  ): Promise<void> {
    if (candidateUserIds.length === 0) return;
    await runRetryableTx(this.txRunner, async (tx) => {
      await this.tasksRepo.lock(tx, taskId);
      const task = await this.tasksRepo.findPressRecord(taskId, tx);
      if (!task || task.deletedAt !== null) {
        await stopOpenTimersForTaskUsers(
          tx,
          {
            eventBus: this.eventBus,
            projects: this.projects,
            alreadyLockedTask: true,
            hidden: true,
          },
          taskId,
          candidateUserIds,
          actorId,
        );
        return;
      }

      const isSecretProject = await isProjectSecretFailClosed(this.projects, task.projectId, tx);
      const projectMembers =
        isSecretProject &&
        task.projectId &&
        this.projects &&
        typeof this.projects.usersWithRoles === 'function'
          ? new Set(await this.projects.usersWithRoles(task.projectId, ALL_PROJECT_ROLES, tx))
          : new Set<string>();

      const revokedUserIds = candidateUserIds.filter((userId) => {
        const isDirect = actorRoles(task, userId).size > 0;
        if (task.confidential && !isDirect) return true;
        if (isSecretProject) {
          if (projectMembers.has(userId)) return false;
          // Прямой участник активной задачи закрытого проекта сохраняет доступ до её закрытия.
          if (isDirect && Boolean(task.systemState) && task.systemState !== 'closed') return false;
          return true;
        }
        return false;
      });

      if (revokedUserIds.length === 0) return;
      await stopOpenTimersForTaskUsers(
        tx,
        {
          eventBus: this.eventBus,
          projects: this.projects,
          alreadyLockedTask: true,
          hidden: true,
        },
        taskId,
        revokedUserIds,
        actorId,
      );
    });
  }
}
