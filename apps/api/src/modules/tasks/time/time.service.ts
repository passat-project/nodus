/* eslint-disable nodus-internal/max-lines-warn -- таймер (#1049): единая машина состояний start/pause/resume/stop и серверная математика сегментов держатся рядом, разрез скрыл бы инвариант накопления */
import { Inject, Injectable, Optional } from '@nestjs/common';
import { z } from 'zod';
import {
  ErrorCode,
  Permission,
  TASK_EVENTS,
  type AuthUser,
  type Paginated,
  type RunningTimer,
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
import { filterActiveTaskAudience } from '../tasks/task-project-move.guard.js';
import { TasksQueryService } from '../tasks/tasks-query.service.js';
import { TasksRepository } from '../tasks/tasks.repository.js';
import { TimeEntriesRepository } from './time-entries.repository.js';
import { assertWorkDateNotInFuture, collectEditedEntryIds } from './time-history.js';
import { elapsedSecondsOf, isRunningTimer, segmentSeconds, timerMinutesOf } from './timer-math.js';

export { elapsedSecondsOf, isRunningTimer, segmentSeconds, timerMinutesOf };

const cursorSchema = z.object({
  d: z.iso.date().optional(),
  t: z.iso.datetime(),
  id: z.uuid(),
});

type EntryRow = {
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
};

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
    // Признак редактирования записей текущей страницы читаем одним запросом из event log (#1374).
    const updatedEvents =
      page.length > 0 && typeof this.repo.findUpdatedTimeEventsByTask === 'function'
        ? await this.repo.findUpdatedTimeEventsByTask(
            taskId,
            page.map((row) => row.id),
          )
        : [];
    const editedIds = collectEditedEntryIds(updatedEvents);
    return {
      items: await this.toDtos(page, editedIds),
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

  async add(user: AuthUser, taskId: string, body: TimeEntryCreateBody): Promise<TimeEntry> {
    const row = await this.assertCanLog(user, taskId);
    const entry = await this.txRunner.run((tx) =>
      this.addManualInTx(tx, user.id, { id: row.id, projectId: row.projectId }, body),
    );
    return (await this.toDtos([entry]))[0]!;
  }

  /** Ручная запись в транзакции вызывающего (#380: окно перехода пишет время
   *  той же логикой, что и «Добавить запись»; право canLogTime проверяет
   *  вызывающий по свежим ролям). Возвращает созданную строку. */
  async addManualInTx(
    tx: TransactionClient,
    actorId: string,
    task: { id: string; projectId: string | null },
    body: TimeEntryCreateBody,
  ): Promise<EntryRow> {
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
    });
    return created;
  }

  /** Удаление записи в транзакции вызывающего (#434: отзыв отметки снимает
   *  записанное ею время). Право проверяет вызывающий — здесь только запись. */
  async removeInTx(tx: TransactionClient, actorId: string, entryId: string): Promise<void> {
    const entry = await this.repo.findByIdInTx(tx, entryId);
    if (!entry) return;
    await this.repo.delete(tx, entryId);
    if (entry.taskId) {
      await this.logged(tx, actorId, entry.taskId, entryId, -entry.minutes, {
        deleted: true,
        ...(entry.date ? { date: entry.date.toISOString().slice(0, 10) } : {}),
        comment: entry.comment ?? null,
        method: entry.method === 'timer' ? 'timer' : 'manual',
        entryMinutes: entry.minutes,
        entryUserId: entry.userId,
      });
    }
  }

  async remove(user: AuthUser, entryId: string): Promise<void> {
    const entry = await this.repo.findById(entryId);
    if (!entry?.taskId) throw DomainException.notFound('Time entry not found');
    await this.query.visibleRow(user, entry.taskId);
    if (entry.userId !== user.id && !user.permissions.includes(Permission.TASK_MANAGE_ANY)) {
      throw DomainException.forbidden('Only author can delete time entry');
    }
    if (isRunningTimer(entry)) {
      throw DomainException.conflict('Running timer cannot be deleted, stop it first');
    }
    await this.txRunner.run(async (tx) => {
      await this.repo.delete(tx, entryId);
      await this.logged(tx, user.id, entry.taskId!, entryId, -entry.minutes, {
        deleted: true,
        ...(entry.date ? { date: entry.date.toISOString().slice(0, 10) } : {}),
        comment: entry.comment ?? null,
        method: entry.method === 'timer' ? 'timer' : 'manual',
        entryMinutes: entry.minutes,
        entryUserId: entry.userId,
      });
    });
  }

  async current(user: AuthUser): Promise<RunningTimer | null> {
    const entry = await this.repo.findRunningTimerWithTask(user.id);
    if (!entry?.task || !entry.startedAt) return null;
    // Доступ к задаче потерян (сняли с задачи) — название не раскрываем;
    // запись остановится стартом следующего таймера или явной остановкой.
    const visible = await this.query.visibleRow(user, entry.task.id).then(
      () => true,
      () => false,
    );
    if (!visible) return null;
    const { startedAt, pausedAt, accumulatedSeconds, task } = entry;
    return this.runningTimerDto({ id: entry.id, startedAt, pausedAt, accumulatedSeconds, task });
  }

  /** DTO открытого таймера (#1049): состояние и elapsedSeconds — на момент
   *  ответа (running дотикал до now, paused заморожен накопленным). */
  private runningTimerDto(
    entry: {
      id: string;
      startedAt: Date;
      pausedAt: Date | null;
      accumulatedSeconds: number;
      task: { id: string; number: number; title: string };
    },
    now: Date = new Date(),
  ): RunningTimer {
    return {
      entryId: entry.id,
      task: entry.task,
      startedAt: entry.startedAt.toISOString(),
      state: entry.pausedAt ? 'paused' : 'running',
      accumulatedSeconds: entry.accumulatedSeconds,
      pausedAt: entry.pausedAt?.toISOString() ?? null,
      elapsedSeconds: elapsedSecondsOf(
        {
          startedAt: entry.startedAt,
          pausedAt: entry.pausedAt,
          accumulatedSeconds: entry.accumulatedSeconds,
        },
        now,
      ),
    };
  }

  async start(user: AuthUser, taskId: string): Promise<RunningTimer> {
    const row = await this.assertCanLog(user, taskId);
    await this.txRunner.run(async (tx) => {
      await this.stopRunning(tx, user.id);
      const now = new Date();
      const entry = await this.repo.createTimer(tx, {
        taskId,
        projectId: row.projectId,
        userId: user.id,
        date: new Date(`${companyDate(now)}T00:00:00Z`),
        startedAt: now,
      });
      await this.eventBus.emit(
        tx,
        TASK_EVENTS.TIMER_STARTED,
        { taskId, number: row.number, audience: [user.id], entryId: entry.id, userId: user.id },
        { actorId: user.id, aggregateType: 'task', aggregateId: taskId },
      );
    });
    return (await this.current(user))!;
  }

  async stop(user: AuthUser): Promise<void> {
    const stopped = await this.txRunner.run((tx) => this.stopRunning(tx, user.id));
    if (!stopped)
      throw new DomainException(ErrorCode.TASK_TIMER_NOT_RUNNING, 'Timer is not running');
  }

  /**
   * Пауза таймера (#1049): текущий сегмент досчитывается в accumulated_seconds,
   * paused_at фиксирует момент остановки отсчёта. Семантически идемпотентна:
   * повторная пауза в paused возвращает текущее состояние без нового события
   * (changed=false — контроллер гасит и аудит); без открытого таймера — 409.
   */
  async pause(user: AuthUser): Promise<{ timer: RunningTimer; changed: boolean }> {
    // Доступ мог быть отозван при открытом таймере: mutation не должна
    // раскрывать актуальное название задачи, которую current() уже скрывает.
    const probe = await this.repo.findRunningTimerWithTask(user.id);
    if (probe?.task) {
      const visible = await this.query.visibleRow(user, probe.task.id).then(
        () => true,
        () => false,
      );
      // Как current(): скрытый таймер неотличим от отсутствующего, иначе
      // разница 404/409 сама раскрывала бы существование скрытой задачи.
      if (!visible)
        throw new DomainException(ErrorCode.TASK_TIMER_NOT_RUNNING, 'Timer is not running');
    }
    const result = await this.txRunner.run(async (tx) => {
      const running = await this.repo.findRunningTimerWithTaskInTx(tx, user.id);
      if (!running?.startedAt || !running.task) return null;
      // В const — narrowing property access сбрасывается await-вызовами ниже.
      const startedAt = running.startedAt;
      const task = running.task;
      const base = { id: running.id, startedAt, task };
      if (running.pausedAt) {
        return {
          entry: {
            ...base,
            pausedAt: running.pausedAt,
            accumulatedSeconds: running.accumulatedSeconds,
          },
          changed: false,
        };
      }
      const now = new Date();
      const accumulatedSeconds = running.accumulatedSeconds + segmentSeconds(startedAt, now);
      const paused = await this.repo.pauseTimer(tx, running.id, now, accumulatedSeconds);
      if (!paused) {
        // Гонка с параллельной паузой (два клиента/двойной клик): запись уже
        // в целевом состоянии — отдаём её как есть, без события и аудита.
        const after = await this.repo.findByIdInTx(tx, running.id);
        if (!after || after.endedAt || !after.pausedAt)
          throw new DomainException(ErrorCode.TASK_TIMER_NOT_RUNNING, 'Timer is not running');
        return {
          entry: {
            ...base,
            pausedAt: after.pausedAt,
            accumulatedSeconds: after.accumulatedSeconds,
          },
          changed: false,
        };
      }
      await this.eventBus.emit(
        tx,
        TASK_EVENTS.TIMER_PAUSED,
        {
          taskId: task.id,
          number: task.number,
          audience: [user.id],
          entryId: running.id,
          userId: user.id,
        },
        { actorId: user.id, aggregateType: 'task', aggregateId: task.id },
      );
      return {
        entry: { ...base, pausedAt: now as Date | null, accumulatedSeconds },
        changed: true,
      };
    });
    if (!result)
      throw new DomainException(ErrorCode.TASK_TIMER_NOT_RUNNING, 'Timer is not running');
    return { timer: this.runningTimerDto(result.entry), changed: result.changed };
  }

  /**
   * Продолжение таймера (#1049): новый рабочий сегмент стартует с now,
   * накопленное прошлых сегментов сохраняется. Семантически идемпотентно:
   * повторный resume в running возвращает текущее состояние без нового
   * события (changed=false — контроллер гасит и аудит); без открытого
   * таймера — 409.
   */
  async resume(user: AuthUser): Promise<{ timer: RunningTimer; changed: boolean }> {
    // Доступ мог быть отозван при открытом таймере: mutation не должна
    // раскрывать актуальное название задачи, которую current() уже скрывает.
    const probe = await this.repo.findRunningTimerWithTask(user.id);
    if (probe?.task) {
      const visible = await this.query.visibleRow(user, probe.task.id).then(
        () => true,
        () => false,
      );
      // Как current(): скрытый таймер неотличим от отсутствующего, иначе
      // разница 404/409 сама раскрывала бы существование скрытой задачи.
      if (!visible)
        throw new DomainException(ErrorCode.TASK_TIMER_NOT_RUNNING, 'Timer is not running');
    }
    const result = await this.txRunner.run(async (tx) => {
      const running = await this.repo.findRunningTimerWithTaskInTx(tx, user.id);
      if (!running?.startedAt || !running.task) return null;
      const startedAt = running.startedAt;
      const task = running.task;
      if (!running.pausedAt) {
        return {
          entry: {
            id: running.id,
            startedAt,
            pausedAt: null,
            accumulatedSeconds: running.accumulatedSeconds,
            task,
          },
          changed: false,
        };
      }
      const now = new Date();
      const resumed = await this.repo.resumeTimer(tx, running.id, now);
      if (!resumed) {
        // Гонка с параллельным продолжением (два клиента/двойной клик):
        // таймер уже тикает — отдаём его как есть, без второго события.
        const after = await this.repo.findByIdInTx(tx, running.id);
        if (!after || after.endedAt || after.pausedAt || !after.startedAt)
          throw new DomainException(ErrorCode.TASK_TIMER_NOT_RUNNING, 'Timer is not running');
        return {
          entry: {
            id: after.id,
            startedAt: after.startedAt,
            pausedAt: null,
            accumulatedSeconds: after.accumulatedSeconds,
            task,
          },
          changed: false,
        };
      }
      await this.eventBus.emit(
        tx,
        TASK_EVENTS.TIMER_RESUMED,
        {
          taskId: task.id,
          number: task.number,
          audience: [user.id],
          entryId: running.id,
          userId: user.id,
        },
        { actorId: user.id, aggregateType: 'task', aggregateId: task.id },
      );
      return {
        entry: {
          id: running.id,
          startedAt: now,
          pausedAt: null,
          accumulatedSeconds: running.accumulatedSeconds,
          task,
        },
        changed: true,
      };
    });
    if (!result)
      throw new DomainException(ErrorCode.TASK_TIMER_NOT_RUNNING, 'Timer is not running');
    return { timer: this.runningTimerDto(result.entry), changed: result.changed };
  }

  private async stopRunning(tx: TransactionClient, userId: string): Promise<boolean> {
    // DATA-04: advisory-лок на пользователя сериализует конкурентные start/stop таймера.
    if (typeof this.repo.lockUserTimer === 'function') {
      await this.repo.lockUserTimer(tx, userId);
    }
    const running = await this.repo.findRunningTimer(userId, tx);
    if (!running?.startedAt) return false;
    const now = new Date();
    // Округление честное, без принудительного минимума: пробежка <30 сек
    // закрывается записью на 0 мин — след запуска в журнале есть, а
    // фантомных минут в spent нет (10 старт-стопов по секунде ≠ +10 мин,
    // вердикт владельца 24.10.2026). Гейт time_logged на spent>0 такая
    // запись не откроет — клик туда-сюда «учёт времени» не имитирует.
    // Пауза (#1049): полные секунды = накопленное прошлых сегментов + текущий
    // сегмент; у paused-таймера текущий сегмент заморожен — только накопленное.
    const minutes = timerMinutesOf(
      {
        startedAt: running.startedAt,
        pausedAt: running.pausedAt,
        accumulatedSeconds: running.accumulatedSeconds,
      },
      now,
    );
    const closed = await this.repo.closeTimer(tx, running.id, now, minutes);
    if (closed === false) return false;
    if (running.taskId) {
      const number = await this.tasks.numberOf(tx, running.taskId);
      await this.eventBus.emit(
        tx,
        TASK_EVENTS.TIMER_STOPPED,
        {
          taskId: running.taskId,
          number,
          audience: [userId],
          entryId: running.id,
          userId,
        },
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
    return true;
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
    },
  ) {
    const task = await this.repo.recalcSpentMinutes(tx, taskId);
    const audience = await filterActiveTaskAudience(this.projects, task, audienceIds(task), tx);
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
        ...meta,
      },
      { actorId, aggregateType: 'task', aggregateId: taskId },
    );
  }

  private async toDtos(
    rows: EntryRow[],
    editedIds: ReadonlySet<string> = new Set(),
  ): Promise<TimeEntry[]> {
    const refs = new Map(
      (await this.profiles.findRefs([...new Set(rows.map((r) => r.userId))])).map((r) => [r.id, r]),
    );
    return rows.map((r) => ({
      id: r.id,
      taskId: r.taskId,
      user: refs.get(r.userId) ?? { id: r.userId, displayName: '—', avatarUrl: null },
      minutes: r.minutes,
      date: r.date.toISOString().slice(0, 10),
      method: r.method as TimeEntry['method'],
      startedAt: r.startedAt?.toISOString() ?? null,
      endedAt: r.endedAt?.toISOString() ?? null,
      pausedAt: r.pausedAt?.toISOString() ?? null,
      accumulatedSeconds: r.accumulatedSeconds,
      comment: r.comment,
      edited: editedIds.has(r.id),
      createdAt: r.createdAt.toISOString(),
    }));
  }
}
