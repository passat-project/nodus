import { Inject, Injectable } from '@nestjs/common';
import {
  Permission,
  TASK_EVENTS,
  type AuthUser,
  type TimeEntry,
  type TimeEntryHistoryItem,
  type TimeEntryUpdateBody,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { audienceIds } from '../access/task-access.js';
import { TasksQueryService } from '../tasks/tasks-query.service.js';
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
  ) {}

  /** Журнал изменений трудозатрат задачи (опционально по одной записи, #1374). */
  async history(user: AuthUser, taskId: string, entryId?: string): Promise<TimeEntryHistoryItem[]> {
    await this.query.visibleRow(user, taskId);
    const events = await this.repo.findTimeEventsByTask(taskId);
    const userIds = collectTimeEventUserIds(events);
    const refs = new Map(
      (userIds.length > 0 ? await this.profiles.findRefs(userIds) : []).map((r) => [r.id, r]),
    );
    return mapTimeEventsToHistory(events, refs, entryId);
  }

  /**
   * Редактирование существующей записи времени (#1374):
   * - автор или `task.manage_any` (плюс видимость задачи);
   * - идущий таймер править нельзя (`409` — сначала стоп);
   * - дата не позже сегодняшнего дня компании (`422`);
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
    await this.query.visibleRow(user, taskId);
    if (entry.userId !== user.id && !user.permissions.includes(Permission.TASK_MANAGE_ANY)) {
      throw DomainException.forbidden('Only author or admin can edit time entry');
    }
    if (isRunningTimer(entry)) {
      throw DomainException.conflict('Running timer cannot be edited, stop it first');
    }
    if (body.date !== undefined) assertWorkDateNotInFuture(body.date);

    const diff = computeTimeEntryChanges(entry, body);
    if (!diff.changed) {
      const updatedEvents =
        typeof this.repo.findUpdatedTimeEventsByTask === 'function'
          ? await this.repo.findUpdatedTimeEventsByTask(taskId)
          : [];
      const edited = collectEditedEntryIds(updatedEvents).has(entry.id);
      return { entry: await this.toDto(entry, edited), changed: false };
    }

    const updated = await this.txRunner.run(async (tx) => {
      const current = await this.repo.findByIdInTx(tx, entryId);
      if (!current?.taskId) throw DomainException.notFound('Time entry not found');
      if (isRunningTimer(current)) {
        throw DomainException.conflict('Running timer cannot be edited, stop it first');
      }
      const saved = await this.repo.update(tx, entryId, {
        minutes: diff.nextMinutes,
        date: new Date(`${diff.nextDateStr}T00:00:00Z`),
        comment: diff.nextComment,
      });
      const task = await this.repo.recalcSpentMinutes(tx, taskId);
      await this.eventBus.emit(
        tx,
        TASK_EVENTS.TIME_UPDATED,
        {
          taskId,
          number: task.number,
          audience: audienceIds(task),
          entryId,
          userId: user.id,
          entryUserId: current.userId,
          minutes: diff.nextMinutes - current.minutes,
          spentMinutes: task.spentMinutes,
          changes: diff.changes,
        },
        { actorId: user.id, aggregateType: 'task', aggregateId: taskId },
      );
      return saved;
    });
    return { entry: await this.toDto(updated, true), changed: true };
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
