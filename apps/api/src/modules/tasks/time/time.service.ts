/* eslint-disable nodus-internal/max-lines-warn -- трудозатраты и таймер (#1049, #1714): единый сервис списка, ручного учёта и машины состояний таймера с общим пересчётом spentMinutes и блокировками tasks→time_entries */
import { Inject, Injectable, Optional } from '@nestjs/common';
import { z } from 'zod';
import {
  ErrorCode,
  Permission,
  TASK_EVENTS,
  type AuthUser,
  type Paginated,
  type RunningTimer,
  type TimeEntriesSummary,
  type TimeEntriesSummaryQuery,
  type TimeEntry,
  type TimeEntryCreateBody,
} from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { decodeCursor, encodeCursor } from '../../../core/pagination/cursor.util.js';
import { companyDate } from '../../../core/time/company-time.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { actorRoles, audienceIds, taskAccess } from '../access/task-access.js';
import type { Viewer } from '../access/task-visibility.js';
import { filterActiveTaskAudience } from '../tasks/task-project-move.guard.js';
import { TasksQueryService } from '../tasks/tasks-query.service.js';
import { TasksRepository } from '../tasks/tasks.repository.js';
import {
  buildRunningTimerDto,
  loadVisibleTaskInTx,
  runRetryableTx,
  toggleUserTimerPauseInTx,
} from './task-timer-stop.helper.js';
import { TimeEntriesRepository } from './time-entries.repository.js';
import { assertWorkDateNotInFuture, collectEditedEntryIds } from './time-history.js';
import {
  buildDeletedTimeMeta,
  elapsedSecondsOf,
  isRunningTimer,
  loadTodayTimerMeta,
  mapTimeEntryRowsToDtos,
  segmentSeconds,
  timerMinutesOf,
  type TimeEntryRow,
} from './timer-math.js';
import { assertTimerStageAllowed } from './timer-stage-policy.js';
import { buildTimeEntriesSummary } from './time-summary.helper.js';

export { elapsedSecondsOf, isRunningTimer, segmentSeconds, timerMinutesOf };

const cursorSchema = z.object({
  d: z.iso.date().optional(),
  t: z.iso.datetime(),
  id: z.uuid(),
});

type StopRunningResult = 'none' | 'stopped' | 'stopped_hidden';

/**
 * Трудозатраты (I14): ручные записи и таймер (один идущий на сотрудника —
 * частичный unique; старт нового останавливает старый). spentMinutes задачи
 * пересчитывается в той же транзакции. Пишут ответственный и соисполнители.
 */
@Injectable()
export class TimeService {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly query: TasksQueryService,
    private readonly repo: TimeEntriesRepository,
    private readonly tasks: TasksRepository,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
  ) {}

  /** Сводка трудозатрат сотрудника за период по видимым задачам (#1855). */
  async summary(user: AuthUser, q: TimeEntriesSummaryQuery): Promise<TimeEntriesSummary> {
    const viewer = await this.query.viewer(user);
    return buildTimeEntriesSummary(user, viewer, q, this.repo, this.projects);
  }

  async list(
    user: AuthUser,
    taskId: string,
    cursor: string | undefined,
    limit: number,
  ): Promise<Paginated<TimeEntry>> {
    await this.query.visibleRow(user, taskId);
    const after = cursor ? decodeCursor(cursor, cursorSchema) : undefined;
    const rows = await this.repo.pageByTask(
      taskId,
      after
        ? {
            ...(after.d ? { d: new Date(`${after.d}T00:00:00Z`) } : {}),
            t: new Date(after.t),
            id: after.id,
          }
        : undefined,
      limit,
    );
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const updatedEvents =
      page.length > 0 && typeof this.repo.findUpdatedTimeEventsByTask === 'function'
        ? await this.repo.findUpdatedTimeEventsByTask(
            taskId,
            page.map((row) => row.id),
          )
        : [];
    return {
      items: await this.toDtos(page, collectEditedEntryIds(updatedEvents)),
      nextCursor:
        rows.length > limit && last
          ? encodeCursor({
              d: last.date.toISOString().slice(0, 10),
              t: last.createdAt.toISOString(),
              id: last.id,
            })
          : null,
    };
  }

  /** Внесение ручной записи времени с перепроверкой видимости, прав и `projectId` под `FOR UPDATE`. */
  async add(user: AuthUser, taskId: string, body: TimeEntryCreateBody): Promise<TimeEntry> {
    assertWorkDateNotInFuture(body.date);
    await this.assertCanLog(user, taskId);
    const viewer = await this.resolveViewer(user);
    const entry = await runRetryableTx(this.txRunner, async (tx) => {
      if (typeof this.repo.lockTask === 'function') await this.repo.lockTask(tx, taskId);
      const fresh = await loadVisibleTaskInTx(tx, this.visDeps(), user, taskId, viewer);
      if (!fresh) throw DomainException.notFound('Task not found');
      if (!taskAccess(actorRoles(fresh, user.id), user.permissions).canLogTime) {
        throw DomainException.forbidden('Time logging not allowed');
      }
      return this.addManualInTx(tx, user.id, { id: fresh.id, projectId: fresh.projectId }, body);
    });
    return (await this.toDtos([entry]))[0]!;
  }

  /** Ручная запись в транзакции вызывающего (#380: право canLogTime проверяет вызывающий). */
  async addManualInTx(
    tx: TransactionClient,
    actorId: string,
    task: { id: string; projectId: string | null },
    body: TimeEntryCreateBody,
    opts?: { effectiveSystemState?: string },
  ): Promise<TimeEntryRow> {
    assertWorkDateNotInFuture(body.date);
    const comment = body.comment?.trim() ? body.comment.trim() : null;
    const created = await this.repo.createManual(tx, {
      taskId: task.id,
      projectId: task.projectId,
      userId: actorId,
      minutes: body.minutes,
      date: new Date(`${body.date}T00:00:00Z`),
      comment,
    });
    await this.logged(tx, actorId, task.id, created.id, created.minutes, {
      date: body.date,
      comment,
      method: 'manual',
      entryMinutes: created.minutes,
      entryUserId: actorId,
      effectiveSystemState: opts?.effectiveSystemState,
    });
    return created;
  }

  /** Удаление записи в транзакции вызывающего (#434: отзыв отметки снимает записанное время). */
  async removeInTx(tx: TransactionClient, actorId: string, entryId: string): Promise<void> {
    const entry = await this.repo.findByIdInTx(tx, entryId);
    if (!entry) return;
    await this.repo.delete(tx, entryId);
    if (entry.taskId) {
      await this.logged(
        tx,
        actorId,
        entry.taskId,
        entryId,
        -entry.minutes,
        buildDeletedTimeMeta(entry),
      );
    }
  }

  /** Удаление записи времени: единый 404 без оракула и перепроверка под `FOR UPDATE` задачи. */
  async remove(user: AuthUser, entryId: string): Promise<void> {
    const entry = await this.repo.findById(entryId);
    if (!entry?.taskId) throw DomainException.notFound('Time entry not found');
    const taskId = entry.taskId;
    try {
      await this.query.visibleRow(user, taskId);
    } catch (err) {
      if (err instanceof DomainException && err.code === ErrorCode.NOT_FOUND) {
        throw DomainException.notFound('Time entry not found');
      }
      throw err;
    }
    await this.assertRemovable(user, entry);
    const viewer = await this.resolveViewer(user);
    await runRetryableTx(this.txRunner, async (tx) => {
      if (typeof this.repo.lockTask === 'function') await this.repo.lockTask(tx, taskId);
      let current = await this.repo.findByIdInTx(tx, entryId);
      if (!current?.taskId || current.taskId !== taskId) {
        throw DomainException.notFound('Time entry not found');
      }
      const freshTask = await loadVisibleTaskInTx(tx, this.visDeps(), user, taskId, viewer);
      if (!freshTask) throw DomainException.notFound('Time entry not found');
      if (isRunningTimer(current) && typeof this.repo.lockUserTimer === 'function') {
        // Соблюдаем порядок блокировок `tasks → userTimer → time_entries` при очистке зависшего таймера (#1918).
        await this.repo.lockUserTimer(tx, current.userId);
        current = await this.repo.findByIdInTx(tx, entryId);
        if (!current?.taskId || current.taskId !== taskId) {
          throw DomainException.notFound('Time entry not found');
        }
      }
      await this.assertRemovable(user, current, tx);
      const wasRunning = isRunningTimer(current);
      await this.repo.delete(tx, entryId);
      if (wasRunning) {
        await this.eventBus.emit(
          tx,
          TASK_EVENTS.TIMER_STOPPED,
          { audience: [current.userId], entryId, userId: current.userId, hidden: true },
          { actorId: user.id, aggregateType: 'task', aggregateId: taskId },
        );
      }
      await this.logged(
        tx,
        user.id,
        taskId,
        entryId,
        -current.minutes,
        buildDeletedTimeMeta(current),
      );
    });
  }

  async current(user: AuthUser): Promise<RunningTimer | null> {
    const entry = await this.repo.findRunningTimerWithTask(user.id);
    if (!entry?.task || !entry.startedAt) return null;
    // Перечитываем проекты без 5-сек кэша, чтобы при отзыве доступа таймер сразу скрылся.
    const viewer = await this.resolveViewer(user, true);
    const visible = await this.query.visibleRow(user, entry.task.id, undefined, viewer).then(
      () => true,
      () => false,
    );
    if (!visible) return null;
    const now = new Date();
    const today = await loadTodayTimerMeta(this.repo, user.id, entry.date, now);
    return buildRunningTimerDto(
      {
        id: entry.id,
        startedAt: entry.startedAt,
        pausedAt: entry.pausedAt,
        accumulatedSeconds: entry.accumulatedSeconds,
        task: entry.task,
      },
      now,
      today,
    );
  }

  /** Старт таймера: блокирует прежнюю и целевую задачи в `id ASC`, проверяет права и стадию, гасит старый и собирает DTO в tx. */
  async start(user: AuthUser, taskId: string): Promise<RunningTimer> {
    await this.assertCanLog(user, taskId);
    const viewer = await this.resolveViewer(user);
    return runRetryableTx(this.txRunner, async (tx) => {
      const probe = await this.repo.findRunningTimer(user.id, tx);
      const oldTaskId = probe?.startedAt ? probe.taskId : null;
      const lockIds = oldTaskId && oldTaskId !== taskId ? [oldTaskId, taskId].sort() : [taskId];
      if (typeof this.repo.lockTask === 'function') {
        for (const id of lockIds) await this.repo.lockTask(tx, id);
      }
      // Проверяем целевую задачу ДО остановки прежнего таймера, чтобы отказ (403/404/409)
      // не сбрасывал текущий активный таймер пользователя (#1974).
      const fresh = await loadVisibleTaskInTx(tx, this.visDeps(), user, taskId, viewer);
      if (!fresh) throw DomainException.notFound('Task not found');
      if (!taskAccess(actorRoles(fresh, user.id), user.permissions).canLogTime) {
        throw DomainException.forbidden('Time logging not allowed');
      }
      await assertTimerStageAllowed(tx, fresh);
      await this.stopRunning(tx, user.id, user, viewer, new Set(lockIds));
      const now = new Date();
      const entryDate = new Date(`${companyDate(now)}T00:00:00Z`);
      const entry = await this.repo.createTimer(tx, {
        taskId,
        projectId: fresh.projectId,
        userId: user.id,
        date: entryDate,
        startedAt: now,
      });
      await this.eventBus.emit(
        tx,
        TASK_EVENTS.TIMER_STARTED,
        { taskId, number: fresh.number, audience: [user.id], entryId: entry.id, userId: user.id },
        { actorId: user.id, aggregateType: 'task', aggregateId: taskId },
      );
      const today = await loadTodayTimerMeta(this.repo, user.id, entry.date ?? entryDate, now, tx);
      return buildRunningTimerDto(
        {
          id: entry.id,
          startedAt: entry.startedAt ?? now,
          pausedAt: entry.pausedAt ?? null,
          accumulatedSeconds: entry.accumulatedSeconds ?? 0,
          task: { id: fresh.id, number: fresh.number, title: fresh.title },
        },
        now,
        today,
      );
    });
  }

  /** Остановка таймера: скрытый таймер коммитится с 0 мин, затем отдаётся 409 без оракула. */
  async stop(user: AuthUser): Promise<void> {
    const viewer = await this.resolveViewer(user, true);
    const status = await runRetryableTx(this.txRunner, (tx) =>
      this.stopRunning(tx, user.id, user, viewer),
    );
    if (status === 'none' || status === 'stopped_hidden') {
      throw new DomainException(ErrorCode.TASK_TIMER_NOT_RUNNING, 'Timer is not running');
    }
  }

  /** Пауза таймера (#1049): сериализация `tasks → userTimer`, проверка видимости в tx и ABA-сверка. */
  async pause(user: AuthUser): Promise<{ timer: RunningTimer; changed: boolean }> {
    return this.togglePause(user, 'pause');
  }

  /** Продолжение таймера (#1049): сериализация `tasks → userTimer`, проверка видимости в tx и ABA-сверка. */
  async resume(user: AuthUser): Promise<{ timer: RunningTimer; changed: boolean }> {
    return this.togglePause(user, 'resume');
  }

  /** Общий путь паузы/возобновления с подгрузкой дневного итога в той же tx (#1974). */
  private async togglePause(
    user: AuthUser,
    mode: 'pause' | 'resume',
  ): Promise<{ timer: RunningTimer; changed: boolean }> {
    const viewer = await this.resolveViewer(user, true);
    const result = await runRetryableTx(this.txRunner, async (tx) => {
      const toggled = await toggleUserTimerPauseInTx(tx, this.repo, this.eventBus, user.id, mode, {
        user,
        visDeps: this.visDeps(),
        viewer,
      });
      if (!toggled) return null;
      const now = new Date();
      const today = await loadTodayTimerMeta(this.repo, user.id, toggled.entry.date, now, tx);
      return { timer: buildRunningTimerDto(toggled.entry, now, today), changed: toggled.changed };
    });
    if (!result) {
      throw new DomainException(ErrorCode.TASK_TIMER_NOT_RUNNING, 'Timer is not running');
    }
    return result;
  }

  /** Остановка открытого таймера пользователя со строгим порядком `tasks → userTimer → time_entries`. */
  private async stopRunning(
    tx: TransactionClient,
    userId: string,
    user?: AuthUser,
    viewer?: Viewer,
    preLockedTaskIds: ReadonlySet<string> = new Set(),
  ): Promise<StopRunningResult> {
    const probe = await this.repo.findRunningTimer(userId, tx);
    if (
      probe?.taskId &&
      !preLockedTaskIds.has(probe.taskId) &&
      typeof this.repo.lockTask === 'function'
    ) {
      await this.repo.lockTask(tx, probe.taskId);
    }
    if (typeof this.repo.lockUserTimer === 'function') await this.repo.lockUserTimer(tx, userId);
    const running = await this.repo.findRunningTimer(userId, tx);
    if (!running?.startedAt) return 'none';
    if (
      running.taskId &&
      running.taskId !== probe?.taskId &&
      !preLockedTaskIds.has(running.taskId) &&
      typeof this.repo.lockTask === 'function'
    ) {
      await this.repo.lockTask(tx, running.taskId);
    }
    const now = new Date();
    let taskNumber: number | undefined;
    if (running.taskId && user) {
      const visibleTask = await loadVisibleTaskInTx(
        tx,
        this.visDeps(),
        user,
        running.taskId,
        viewer,
      );
      if (!visibleTask) {
        const closed = await this.repo.closeTimer(tx, running.id, now, 0);
        if (closed === false) return 'none';
        await this.eventBus.emit(
          tx,
          TASK_EVENTS.TIMER_STOPPED,
          { audience: [userId], entryId: running.id, userId, hidden: true },
          { actorId: userId, aggregateType: 'task', aggregateId: running.taskId },
        );
        return 'stopped_hidden';
      }
      taskNumber = visibleTask.number;
    }
    const minutes = timerMinutesOf(
      {
        startedAt: running.startedAt,
        pausedAt: running.pausedAt,
        accumulatedSeconds: running.accumulatedSeconds,
      },
      now,
    );
    const closed = await this.repo.closeTimer(tx, running.id, now, minutes);
    if (closed === false) return 'none';
    if (running.taskId) {
      const number = taskNumber ?? (await this.tasks.numberOf(tx, running.taskId));
      await this.eventBus.emit(
        tx,
        TASK_EVENTS.TIMER_STOPPED,
        { taskId: running.taskId, number, audience: [userId], entryId: running.id, userId },
        { actorId: userId, aggregateType: 'task', aggregateId: running.taskId },
      );
      await this.logged(tx, userId, running.taskId, running.id, minutes, {
        ...(running.date ? { date: running.date.toISOString().slice(0, 10) } : {}),
        comment: running.comment ?? null,
        method: 'timer',
        entryMinutes: minutes,
        entryUserId: userId,
      });
    }
    return 'stopped';
  }

  private async assertRemovable(
    user: AuthUser,
    entry: { userId: string; method: string; endedAt: Date | null },
    tx?: TransactionClient,
  ): Promise<void> {
    if (entry.userId !== user.id && !user.permissions.includes(Permission.TASK_MANAGE_ANY)) {
      throw DomainException.forbidden('Only author can delete time entry');
    }
    if (isRunningTimer(entry)) {
      // Администратор с `task.manage_any` вправе удалить зависший таймер деактивированного сотрудника (#1918).
      const canCleanupDeactivated =
        entry.userId !== user.id &&
        user.permissions.includes(Permission.TASK_MANAGE_ANY) &&
        (await this.isDeactivatedUser(entry.userId, tx));
      if (!canCleanupDeactivated) {
        throw DomainException.conflict('Running timer cannot be deleted, stop it first');
      }
    }
  }

  /** Проверяет, деактивирован ли автор записи времени (fail-closed: без метода порта — активен). */
  private async isDeactivatedUser(userId: string, tx?: TransactionClient): Promise<boolean> {
    if (typeof this.profiles.filterActiveUserIds !== 'function') return false;
    const active = await this.profiles.filterActiveUserIds([userId], tx);
    return !active.includes(userId);
  }

  private visDeps() {
    return { tasks: this.tasks, query: this.query, projects: this.projects };
  }

  private async resolveViewer(user: AuthUser, freshProjects = false): Promise<Viewer | undefined> {
    return typeof this.query.viewer === 'function'
      ? this.query.viewer(user, freshProjects ? { freshProjects: true } : undefined)
      : undefined;
  }

  private async assertCanLog(user: AuthUser, taskId: string) {
    const row = await this.query.visibleRow(user, taskId);
    if (!taskAccess(actorRoles(row, user.id), user.permissions).canLogTime) {
      throw DomainException.forbidden('Time logging not allowed');
    }
    return row;
  }

  /** Пересчёт spentMinutes в той же tx + событие (delta < 0 — удаление). */
  private async logged(
    tx: TransactionClient,
    actorId: string,
    taskId: string,
    entryId: string,
    delta: number,
    meta?: {
      date?: string;
      comment?: string | null;
      method?: 'manual' | 'timer';
      entryMinutes?: number;
      entryUserId?: string;
      deleted?: boolean;
      effectiveSystemState?: string;
    },
  ) {
    const task = await this.repo.recalcSpentMinutes(tx, taskId);
    const { effectiveSystemState, ...payloadMeta } = meta ?? {};
    const audienceTask = effectiveSystemState
      ? { ...task, systemState: effectiveSystemState }
      : task;
    const audience = await filterActiveTaskAudience(
      this.projects,
      audienceTask,
      audienceIds(task),
      tx,
    );
    await this.eventBus.emit(
      tx,
      TASK_EVENTS.TIME_LOGGED,
      {
        taskId,
        number: task.number,
        audience,
        entryId,
        userId: actorId,
        minutes: delta,
        spentMinutes: task.spentMinutes,
        ...(task.parentId ? { parentId: task.parentId } : {}),
        ...payloadMeta,
      },
      { actorId, aggregateType: 'task', aggregateId: taskId },
    );
  }

  private async toDtos(
    rows: TimeEntryRow[],
    editedIds: ReadonlySet<string> = new Set(),
  ): Promise<TimeEntry[]> {
    const refs = new Map(
      (await this.profiles.findRefs([...new Set(rows.map((r) => r.userId))])).map((r) => [r.id, r]),
    );
    return mapTimeEntryRowsToDtos(rows, refs, editedIds);
  }
}
