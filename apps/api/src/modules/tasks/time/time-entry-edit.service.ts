import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ErrorCode,
  Permission,
  TASK_EVENTS,
  type AuthUser,
  type TimeEntry,
  type TimeEntryHistoryItem,
  type TimeEntryUpdateBody,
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
import { audienceIds } from '../access/task-access.js';
import { filterActiveTaskAudience } from '../tasks/task-project-move.guard.js';
import { TasksQueryService } from '../tasks/tasks-query.service.js';
import { TasksRepository } from '../tasks/tasks.repository.js';
import { loadVisibleTaskInTx, runRetryableTx } from './task-timer-stop.helper.js';
import { TimeEntriesRepository } from './time-entries.repository.js';
import {
  assertWorkDateNotInFuture,
  collectEditedEntryIds,
  collectTimeEventUserIds,
  computeTimeEntryChanges,
  mapTimeEventsToHistory,
} from './time-history.js';
import { isRunningTimer } from './timer-math.js';

/**
 * Редактирование записей времени и чтение журнала изменений из `events` (#1374).
 * Вынесено из `TimeService` по I5: правка/история отделены от машины состояний таймера.
 */
@Injectable()
export class TimeEntryEditService {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly query: TasksQueryService,
    private readonly repo: TimeEntriesRepository,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
    @Optional() private readonly tasks?: TasksRepository,
  ) {}

  /** Журнал изменений трудозатрат задачи (опционально по одной записи, #1374). */
  async history(user: AuthUser, taskId: string, entryId?: string): Promise<TimeEntryHistoryItem[]> {
    await this.query.visibleRow(user, taskId);
    const events = await this.repo.findTimeEventsByTask(taskId, entryId);
    const userIds = collectTimeEventUserIds(events);
    const refs = new Map(
      (userIds.length > 0 ? await this.profiles.findRefs(userIds) : []).map((r) => [r.id, r]),
    );
    return mapTimeEventsToHistory(events, refs, entryId);
  }

  /**
   * Редактирование существующей записи времени (#1374):
   * - автор или `task.manage_any` (плюс видимость задачи, единый 404 без оракула);
   * - идущий таймер править нельзя (`409` — сначала стоп);
   * - дата не позже сегодняшнего дня компании (`422`);
   * - сериализуется под `FOR UPDATE` строки задачи до чтения `current` и расчёта diff;
   * - при отсутствии фактических изменений — `changed: false` без события и аудита.
   */
  async update(
    user: AuthUser,
    entryId: string,
    body: TimeEntryUpdateBody,
  ): Promise<{ entry: TimeEntry; changed: boolean }> {
    const entry = await this.repo.findById(entryId);
    if (!entry?.taskId) throw DomainException.notFound('Time entry not found');
    const taskId = entry.taskId;
    try {
      await this.query.visibleRow(user, taskId);
    } catch (err) {
      // Унифицируем 404, чтобы чужая скрытая запись и несуществующий entryId были неразличимы.
      if (err instanceof DomainException && err.code === ErrorCode.NOT_FOUND) {
        throw DomainException.notFound('Time entry not found');
      }
      throw err;
    }
    if (entry.userId !== user.id && !user.permissions.includes(Permission.TASK_MANAGE_ANY)) {
      throw DomainException.forbidden('Only author or admin can edit time entry');
    }
    await this.assertNotBlockedRunningTimer(user, entry);
    if (body.date !== undefined) assertWorkDateNotInFuture(body.date);
    const viewer =
      typeof this.query.viewer === 'function' ? await this.query.viewer(user) : undefined;

    const txResult = await runRetryableTx(this.txRunner, async (tx) => {
      await this.repo.lockTask(tx, taskId);
      let current = await this.repo.findByIdInTx(tx, entryId);
      if (!current?.taskId || current.taskId !== taskId) {
        throw DomainException.notFound('Time entry not found');
      }
      // Перепроверяем живой статус (`deletedAt === null`) и видимость задачи в `tx` (единый 404).
      const freshTask = await loadVisibleTaskInTx(
        tx,
        { tasks: this.tasks, query: this.query, projects: this.projects },
        user,
        taskId,
        viewer,
      );
      if (!freshTask) throw DomainException.notFound('Time entry not found');
      if (current.userId !== user.id && !user.permissions.includes(Permission.TASK_MANAGE_ANY)) {
        throw DomainException.forbidden('Only author or admin can edit time entry');
      }
      if (isRunningTimer(current) && typeof this.repo.lockUserTimer === 'function') {
        // Соблюдаем порядок блокировок `tasks → userTimer → time_entries` при правке зависшего таймера (#1918).
        await this.repo.lockUserTimer(tx, current.userId);
        current = await this.repo.findByIdInTx(tx, entryId);
        if (!current?.taskId || current.taskId !== taskId) {
          throw DomainException.notFound('Time entry not found');
        }
      }
      await this.assertNotBlockedRunningTimer(user, current, tx);
      const wasRunning = isRunningTimer(current);
      if (wasRunning) {
        const now = new Date();
        if (typeof this.repo.closeTimer === 'function') {
          await this.repo.closeTimer(tx, entryId, now, current.minutes);
        }
        await this.eventBus.emit(
          tx,
          TASK_EVENTS.TIMER_STOPPED,
          { audience: [current.userId], entryId, userId: current.userId, hidden: true },
          { actorId: user.id, aggregateType: 'task', aggregateId: taskId },
        );
      }
      // Вычисляем diff строго внутри транзакции по актуальному `current` под блокировкой.
      const diff = computeTimeEntryChanges(current, body);
      if (!diff.changed && !wasRunning) return { saved: current, changed: false as const };

      const saved = await this.repo.update(tx, entryId, {
        minutes: diff.nextMinutes,
        date: new Date(`${diff.nextDateStr}T00:00:00Z`),
        comment: diff.nextComment,
      });
      const task = await this.repo.recalcSpentMinutes(tx, taskId);
      const audience = await filterActiveTaskAudience(this.projects, task, audienceIds(task), tx);
      await this.eventBus.emit(
        tx,
        TASK_EVENTS.TIME_UPDATED,
        {
          taskId,
          number: task.number,
          audience,
          entryId,
          userId: user.id,
          entryUserId: current.userId,
          minutes: wasRunning ? diff.nextMinutes : diff.nextMinutes - current.minutes,
          spentMinutes: task.spentMinutes,
          changes: diff.changes,
          ...(task.parentId ? { parentId: task.parentId } : {}),
        },
        { actorId: user.id, aggregateType: 'task', aggregateId: taskId },
      );
      return { saved, changed: true as const };
    });

    if (!txResult.changed) {
      const updatedEvents =
        typeof this.repo.findUpdatedTimeEventsByTask === 'function'
          ? await this.repo.findUpdatedTimeEventsByTask(taskId, [entryId])
          : [];
      const edited = collectEditedEntryIds(updatedEvents).has(entryId);
      return { entry: await this.toDto(txResult.saved, edited), changed: false };
    }
    return { entry: await this.toDto(txResult.saved, true), changed: true };
  }

  /**
   * Запрещает редактирование активного таймера, кроме случая зависшего чужого
   * таймера деактивированного сотрудника, который правит администратор (`task.manage_any`, #1918).
   */
  private async assertNotBlockedRunningTimer(
    user: AuthUser,
    entry: { userId: string; method: string; endedAt: Date | null },
    tx?: TransactionClient,
  ): Promise<void> {
    if (!isRunningTimer(entry)) return;
    if (
      entry.userId !== user.id &&
      user.permissions.includes(Permission.TASK_MANAGE_ANY) &&
      typeof this.profiles.filterActiveUserIds === 'function'
    ) {
      const active = await this.profiles.filterActiveUserIds([entry.userId], tx);
      if (!active.includes(entry.userId)) return;
    }
    throw DomainException.conflict('Running timer cannot be edited, stop it first');
  }

  /** Преобразует запись БД в клиентский DTO с профилем автора. */
  private async toDto(
    r: {
      id: string;
      taskId: string | null;
      userId: string;
      minutes: number;
      date: Date;
      method: string;
      startedAt: Date | null;
      endedAt: Date | null;
      pausedAt: Date | null;
      accumulatedSeconds: number;
      comment: string | null;
      createdAt: Date;
    },
    edited: boolean,
  ): Promise<TimeEntry> {
    const refs = await this.profiles.findRefs([r.userId]);
    const user = refs[0] ?? { id: r.userId, displayName: '—', avatarUrl: null };
    return {
      id: r.id,
      taskId: r.taskId,
      user,
      minutes: r.minutes,
      date: r.date.toISOString().slice(0, 10),
      method: r.method as TimeEntry['method'],
      startedAt: r.startedAt?.toISOString() ?? null,
      endedAt: r.endedAt?.toISOString() ?? null,
      pausedAt: r.pausedAt?.toISOString() ?? null,
      accumulatedSeconds: r.accumulatedSeconds,
      comment: r.comment,
      edited,
      createdAt: r.createdAt.toISOString(),
    };
  }
}
