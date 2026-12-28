import { ErrorCode, TASK_EVENTS, type AuthUser } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import { actorRoles, audienceIds, taskAccess } from '../access/task-access.js';
import { visibleTasksWhere, type Viewer } from '../access/task-visibility.js';
import { assertTaskVisibleInTx } from '../attachments/task-attachments-privacy.helper.js';
import { filterActiveTaskAudience } from '../tasks/task-project-move.guard.js';
import type { TasksQueryService } from '../tasks/tasks-query.service.js';
import type { TasksRepository } from '../tasks/tasks.repository.js';
import type { TimeEntriesRepository } from './time-entries.repository.js';
import {
  buildRunningTimerDto,
  runRetryableTx,
  segmentSeconds,
  timerMinutesOf,
} from './timer-math.js';
import { assertTimerStageAllowed } from './timer-stage-policy.js';

export { buildRunningTimerDto, runRetryableTx };

/** Минимальный срез задачи, возвращаемый проверкой видимости внутри транзакции. */
export interface VisibleTaskInTx {
  id: string;
  number: number;
  title: string;
  projectId: string | null;
  workflowId?: string | null;
  systemState: string;
  confidential: boolean;
  deletedAt: Date | null;
  creatorId: string;
  assigneeId: string;
  participants: readonly { userId: string; role: string }[];
}

/** Зависимости для принудительного закрытия открытых таймеров задачи в tx. */
export interface StopTaskTimersDeps {
  eventBus: EventBus;
  projects?: ProjectReader;
  alreadyLockedTask?: boolean;
  hidden?: boolean;
  now?: Date;
}

/**
 * Перечитывает и проверяет видимость задачи строго внутри транзакции (`tx`)
 * без второго соединения пула: проверяет `deletedAt === null`, состав,
 * `confidential` и свежую секретность/членство проекта без TTL-кэша.
 */
export async function loadVisibleTaskInTx(
  tx: TransactionClient,
  deps: {
    tasks?: Pick<TasksRepository, 'findOne'>;
    query: Pick<TasksQueryService, 'visibleRow'> & Partial<Pick<TasksQueryService, 'viewer'>>;
    projects?: ProjectReader;
  },
  user: AuthUser,
  taskId: string,
  viewer?: Viewer,
): Promise<VisibleTaskInTx | null> {
  if (viewer && deps.tasks && typeof deps.tasks.findOne === 'function') {
    const row = await deps.tasks.findOne(
      { AND: [{ id: taskId }, visibleTasksWhere(viewer, 'all')] },
      user.id,
      tx,
    );
    if (!row || row.deletedAt !== null) return null;
    return assertTaskVisibleInTx(deps.projects, user, row, tx).then(
      () => row,
      () => null,
    );
  }
  try {
    const row = (await deps.query.visibleRow(user, taskId)) as Partial<VisibleTaskInTx> & {
      id: string;
      number: number;
      creatorId: string;
      assigneeId: string;
    };
    if (!row || (row.deletedAt !== undefined && row.deletedAt !== null)) return null;
    const normalized: VisibleTaskInTx = {
      id: row.id,
      number: row.number,
      title: row.title ?? '',
      projectId: row.projectId ?? null,
      workflowId: row.workflowId ?? null,
      systemState: row.systemState ?? '',
      confidential: Boolean(row.confidential),
      deletedAt: row.deletedAt ?? null,
      creatorId: row.creatorId,
      assigneeId: row.assigneeId,
      participants: row.participants ?? [],
    };
    if (deps.projects && (normalized.projectId || normalized.confidential)) {
      await assertTaskVisibleInTx(deps.projects, user, normalized, tx);
    }
    return normalized;
  } catch {
    return null;
  }
}

/** Пауза/продолжение таймера пользователя внутри tx с `tasks → userTimer`,
 *  проверкой актуального доступа (`loadVisibleTaskInTx`) и ABA-сверкой снимка. */
export async function toggleUserTimerPauseInTx(
  tx: TransactionClient,
  repo: TimeEntriesRepository,
  eventBus: EventBus,
  userId: string,
  mode: 'pause' | 'resume',
  access?: {
    user: AuthUser;
    visDeps: {
      tasks?: Pick<TasksRepository, 'findOne'>;
      query: Pick<TasksQueryService, 'visibleRow'> & Partial<Pick<TasksQueryService, 'viewer'>>;
      projects?: ProjectReader;
    };
    viewer?: Viewer;
  },
) {
  const probe = await repo.findRunningTimerWithTaskInTx(tx, userId);
  if (probe?.task?.id && typeof repo.lockTask === 'function') {
    await repo.lockTask(tx, probe.task.id);
  }
  if (typeof repo.lockUserTimer === 'function') await repo.lockUserTimer(tx, userId);
  const running = await repo.findRunningTimerWithTaskInTx(tx, userId);
  if (!running?.startedAt || !running.task) return null;
  if (access) {
    const visibleTask = await loadVisibleTaskInTx(
      tx,
      access.visDeps,
      access.user,
      running.task.id,
      access.viewer,
    );
    if (!visibleTask) {
      await repo.closeTimer(tx, running.id, new Date(), 0);
      await eventBus.emit(
        tx,
        TASK_EVENTS.TIMER_STOPPED,
        { audience: [userId], entryId: running.id, userId, hidden: true },
        { actorId: userId, aggregateType: 'task', aggregateId: running.task.id },
      );
      return null;
    }
    if (mode === 'resume') {
      // Перепроверяем право `canLogTime` ДО проверки стадии, чтобы снятый с роли или
      // лишившийся `task.manage_any` пользователь получал 403, а не 200 или 409 (#1974).
      if (
        !taskAccess(actorRoles(visibleTask, access.user.id), access.user.permissions).canLogTime
      ) {
        throw DomainException.forbidden('Time logging not allowed');
      }
      // Не даём возобновить приостановленный таймер, если задача уже вышла из «В работе» (#1974).
      await assertTimerStageAllowed(tx, visibleTask);
    }
  }
  const { id, startedAt, pausedAt, accumulatedSeconds, date, task } = running;
  const notRunning = () =>
    new DomainException(ErrorCode.TASK_TIMER_NOT_RUNNING, 'Timer is not running');

  if (mode === 'pause') {
    if (pausedAt)
      return {
        entry: { id, startedAt, pausedAt, accumulatedSeconds, date, task },
        changed: false,
      };
    const now = new Date();
    const nextAcc = accumulatedSeconds + segmentSeconds(startedAt, now);
    const ok = await repo.pauseTimer(tx, id, now, nextAcc, { startedAt, accumulatedSeconds });
    if (!ok) {
      const after = await repo.findByIdInTx(tx, id);
      if (!after || after.endedAt || !after.pausedAt) throw notRunning();
      return {
        entry: {
          id,
          startedAt,
          pausedAt: after.pausedAt,
          accumulatedSeconds: after.accumulatedSeconds,
          date: after.date,
          task,
        },
        changed: false,
      };
    }
    await eventBus.emit(
      tx,
      TASK_EVENTS.TIMER_PAUSED,
      { taskId: task.id, number: task.number, audience: [userId], entryId: id, userId },
      { actorId: userId, aggregateType: 'task', aggregateId: task.id },
    );
    return {
      entry: {
        id,
        startedAt,
        pausedAt: now as Date | null,
        accumulatedSeconds: nextAcc,
        date,
        task,
      },
      changed: true,
    };
  }

  if (!pausedAt)
    return {
      entry: { id, startedAt, pausedAt: null, accumulatedSeconds, date, task },
      changed: false,
    };
  const now = new Date();
  const ok = await repo.resumeTimer(tx, id, now, { pausedAt });
  if (!ok) {
    const after = await repo.findByIdInTx(tx, id);
    if (!after || after.endedAt || after.pausedAt || !after.startedAt) throw notRunning();
    return {
      entry: {
        id: after.id,
        startedAt: after.startedAt,
        pausedAt: null,
        accumulatedSeconds: after.accumulatedSeconds,
        date: after.date,
        task,
      },
      changed: false,
    };
  }
  await eventBus.emit(
    tx,
    TASK_EVENTS.TIMER_RESUMED,
    { taskId: task.id, number: task.number, audience: [userId], entryId: id, userId },
    { actorId: userId, aggregateType: 'task', aggregateId: task.id },
  );
  return {
    entry: { id, startedAt: now, pausedAt: null, accumulatedSeconds, date, task },
    changed: true,
  };
}

/**
 * Закрывает открытые таймеры указанных пользователей по задаче внутри транзакции.
 * Строго соблюдает порядок `tasks → userTimer(userId ASC) → time_entries`,
 * начисляет реальные минуты на момент отзыва, пересчитывает `spentMinutes`,
 * эмитит `task.timer_stopped` (при `hidden: true` — без `taskId`/`number`) и `task.time_logged`.
 */
export async function stopOpenTimersForTaskUsers(
  tx: TransactionClient,
  deps: StopTaskTimersDeps,
  taskId: string,
  userIds: readonly string[],
  actorId: string | null,
): Promise<{ entryId: string; userId: string; minutes: number }[]> {
  const uniqueUserIds = [
    ...new Set(userIds.filter((id) => typeof id === 'string' && id.length > 0)),
  ].sort();
  if (uniqueUserIds.length === 0) return [];
  if (!deps.alreadyLockedTask) {
    await tx.$executeRaw`SELECT 1 FROM tasks WHERE id = ${taskId}::uuid FOR UPDATE`;
  }
  const candidates = await tx.timeEntry.findMany({
    where: { taskId, userId: { in: uniqueUserIds }, method: 'timer', endedAt: null },
    select: { id: true, userId: true },
    orderBy: [{ userId: 'asc' }, { id: 'asc' }],
  });
  if (candidates.length === 0) return [];
  const candidateUserIds = [...new Set(candidates.map((item) => item.userId))].sort();
  for (const userId of candidateUserIds) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('nodus:timer:' || ${userId}))`;
  }
  const running = await tx.timeEntry.findMany({
    where: { taskId, userId: { in: candidateUserIds }, method: 'timer', endedAt: null },
    select: {
      id: true,
      userId: true,
      startedAt: true,
      pausedAt: true,
      accumulatedSeconds: true,
      date: true,
      comment: true,
    },
    orderBy: [{ userId: 'asc' }, { id: 'asc' }],
  });
  if (running.length === 0) return [];

  const now = deps.now ?? new Date();
  const hidden = deps.hidden ?? true;
  const stopped: Array<(typeof running)[number] & { minutes: number }> = [];
  for (const entry of running) {
    const minutes = entry.startedAt
      ? timerMinutesOf({ ...entry, startedAt: entry.startedAt }, now)
      : 0;
    const updated = await tx.timeEntry.updateMany({
      where: { id: entry.id, endedAt: null },
      data: { endedAt: now, minutes, pausedAt: null },
    });
    if (updated.count === 1) stopped.push({ ...entry, minutes });
  }
  if (stopped.length === 0) return [];

  const agg = await tx.timeEntry.aggregate({
    where: { taskId, NOT: { method: 'timer', endedAt: null } },
    _sum: { minutes: true },
  });
  const task = await tx.task.update({
    where: { id: taskId },
    data: { spentMinutes: agg._sum.minutes ?? 0 },
    include: { participants: true },
  });
  const stoppedUsers = new Set(stopped.map((item) => item.userId));
  const rawAudience = hidden
    ? audienceIds(task).filter((id) => !stoppedUsers.has(id))
    : audienceIds(task);
  const audience = await filterActiveTaskAudience(deps.projects, task, rawAudience, tx);

  for (const item of stopped) {
    const meta = { actorId, aggregateType: 'task', aggregateId: taskId };
    await deps.eventBus.emit(
      tx,
      TASK_EVENTS.TIMER_STOPPED,
      hidden
        ? { audience: [item.userId], entryId: item.id, userId: item.userId, hidden: true }
        : {
            taskId,
            number: task.number,
            audience: [item.userId],
            entryId: item.id,
            userId: item.userId,
          },
      meta,
    );
    await deps.eventBus.emit(
      tx,
      TASK_EVENTS.TIME_LOGGED,
      {
        taskId,
        number: task.number,
        audience,
        entryId: item.id,
        userId: item.userId,
        minutes: item.minutes,
        spentMinutes: task.spentMinutes,
        ...(task.parentId ? { parentId: task.parentId } : {}),
        ...(item.date ? { date: item.date.toISOString().slice(0, 10) } : {}),
        comment: item.comment ?? null,
        method: 'timer',
        entryMinutes: item.minutes,
        entryUserId: item.userId,
      },
      meta,
    );
  }
  return stopped.map(({ id: entryId, userId, minutes }) => ({ entryId, userId, minutes }));
}
