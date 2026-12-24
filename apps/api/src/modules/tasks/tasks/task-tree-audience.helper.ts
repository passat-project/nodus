import { TASK_EVENTS } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import { timerMinutesOf } from '../time/timer-math.js';
import { filterActiveTaskAudience } from './task-project-move.guard.js';

/** Живые прямые подзадачи с участниками и `projectId` — для эмиссии `task.updated` при удалении родителя (#1452). */
export function queryChildrenWithParticipants(tx: TransactionClient, parentId: string) {
  return tx.task.findMany({
    where: { parentId, deletedAt: null },
    select: {
      id: true,
      number: true,
      projectId: true,
      systemState: true,
      creatorId: true,
      assigneeId: true,
      participants: { select: { userId: true } },
    },
  });
}

/** Участники живой родительской задачи для обезличенного WS-сигнала родителя (#1452),
 *  отфильтрованные по членству в секретном проекте (без утечки внешним участникам). */
export async function queryParentAudienceIds(
  tx: TransactionClient,
  parentId: string | null | undefined,
  projects?: ProjectReader,
): Promise<string[]> {
  if (!parentId) return [];
  const parent = await tx.task.findFirst({
    where: { id: parentId, deletedAt: null },
    select: {
      projectId: true,
      systemState: true,
      creatorId: true,
      assigneeId: true,
      participants: { select: { userId: true } },
    },
  });
  if (!parent) return [];
  const raw = [
    ...new Set([parent.creatorId, parent.assigneeId, ...parent.participants.map((p) => p.userId)]),
  ];
  return filterActiveTaskAudience(projects, parent, raw, tx);
}

/** Переносит `time_entries.project_id` вслед за задачей при смене проекта (#1454). */
export async function syncTaskTimeEntriesProject(
  tx: TransactionClient,
  taskId: string,
  projectId: string | null,
): Promise<void> {
  await tx.timeEntry.updateMany({ where: { taskId }, data: { projectId } });
}

/** Останавливает все открытые таймеры мягко удалённой задачи (#1454) под `userTimer`
 *  в порядке `userId ASC` и с CAS `endedAt: null`, чтобы исключить гонки с pause/resume/stop. */
export async function stopTaskRunningTimers(
  tx: TransactionClient,
  taskId: string,
  now: Date,
): Promise<{ id: string; userId: string }[]> {
  const candidates = await tx.timeEntry.findMany({
    where: { taskId, method: 'timer', endedAt: null },
    select: { id: true, userId: true },
    orderBy: [{ userId: 'asc' }, { id: 'asc' }],
  });
  if (candidates.length === 0) return [];
  const userIds = [...new Set(candidates.map((entry) => entry.userId))].sort();
  if (typeof tx.$executeRaw === 'function') {
    for (const userId of userIds) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('nodus:timer:' || ${userId}))`;
    }
  }
  const running = await tx.timeEntry.findMany({
    where: { taskId, userId: { in: userIds }, method: 'timer', endedAt: null },
    select: { id: true, userId: true, startedAt: true, pausedAt: true, accumulatedSeconds: true },
    orderBy: [{ userId: 'asc' }, { id: 'asc' }],
  });
  const stopped: { id: string; userId: string }[] = [];
  for (const entry of running) {
    const minutes = entry.startedAt
      ? timerMinutesOf(
          {
            startedAt: entry.startedAt,
            pausedAt: entry.pausedAt,
            accumulatedSeconds: entry.accumulatedSeconds,
          },
          now,
        )
      : 0;
    if (typeof tx.timeEntry.updateMany === 'function') {
      const updated = await tx.timeEntry.updateMany({
        where: { id: entry.id, endedAt: null },
        data: { endedAt: now, pausedAt: null, minutes },
      });
      if (updated.count === 1) stopped.push({ id: entry.id, userId: entry.userId });
    } else {
      await tx.timeEntry.update({
        where: { id: entry.id },
        data: { endedAt: now, pausedAt: null, minutes },
      });
      stopped.push({ id: entry.id, userId: entry.userId });
    }
  }
  return stopped;
}

/** Эмитит события остановки таймеров и перепривязки детей при мягком удалении задачи (#1452, #1454). */
/** Публикует события удаления задачи: таймеры, перепривязку детей и финальное `task.deleted` (#1452, #1545). */
export async function finalizeSoftDeleteInTx(params: {
  tx: TransactionClient;
  repo: {
    liveAncestorId: (tx: TransactionClient, id: string) => Promise<string | null>;
    findChildrenWithParticipants?: (
      tx: TransactionClient,
      id: string,
    ) => Promise<
      {
        id: string;
        number: number;
        projectId?: string | null;
        systemState?: string;
        creatorId: string;
        assigneeId: string;
        participants: readonly { userId: string }[];
      }[]
    >;
    parentAudienceIds?: (tx: TransactionClient, parentId: string) => Promise<string[]>;
    softDelete: (tx: TransactionClient, id: string, at: Date) => Promise<void>;
    stopRunningTimersForTask?: (
      tx: TransactionClient,
      id: string,
      at: Date,
    ) => Promise<{ id: string; userId: string }[]>;
    reparentChildren: (tx: TransactionClient, id: string, heir: string | null) => Promise<void>;
  };
  eventBus: EventBus;
  projects: ProjectReader;
  press: { cancelForRecord: (tx: TransactionClient, kind: 'task', id: string) => Promise<void> };
  holders?: { recompute: (tx: TransactionClient, id: string) => Promise<unknown> };
  actorId: string;
  taskId: string;
  fresh: {
    number: number;
    title: string;
    assigneeId: string;
    creatorId: string;
    systemState: string;
    projectId: string | null;
    nodeId: string | null;
    parentId: string | null;
    participants: readonly { userId: string; role: string }[];
  };
  emitDeleted: (parentAudience: readonly string[]) => Promise<void>;
}): Promise<void> {
  const { tx, repo, eventBus, projects, press, holders, actorId, taskId, fresh, emitDeleted } =
    params;
  const heir = await repo.liveAncestorId(tx, taskId);
  const children =
    typeof repo.findChildrenWithParticipants === 'function'
      ? await repo.findChildrenWithParticipants(tx, taskId)
      : [];
  const heirAudience =
    heir && children.length > 0 && typeof repo.parentAudienceIds === 'function'
      ? await repo.parentAudienceIds(tx, heir)
      : [];
  const deletedAt = new Date();
  await repo.softDelete(tx, taskId, deletedAt);
  const stoppedTimers =
    typeof repo.stopRunningTimersForTask === 'function'
      ? await repo.stopRunningTimersForTask(tx, taskId, deletedAt)
      : [];
  await repo.reparentChildren(tx, taskId, heir);
  await emitDeleteSideEffectEvents(eventBus, tx, {
    actorId,
    taskId,
    taskNumber: fresh.number,
    heirId: heir,
    heirAudience,
    stoppedTimers,
    projects,
    children,
  });
  await press.cancelForRecord(tx, 'task', taskId);
  if (holders) await holders.recompute(tx, taskId);
  const parentAudience =
    fresh.parentId && typeof repo.parentAudienceIds === 'function'
      ? await repo.parentAudienceIds(tx, fresh.parentId)
      : [];
  await emitDeleted(parentAudience);
}

/** Эмитит события остановки таймеров и перепривязки детей при мягком удалении задачи (#1452, #1454). */
export async function emitDeleteSideEffectEvents(
  eventBus: EventBus,
  tx: TransactionClient,
  args: {
    actorId: string;
    taskId: string;
    taskNumber: number;
    heirId: string | null;
    heirAudience: readonly string[];
    stoppedTimers: readonly { id: string; userId: string }[];
    projects?: ProjectReader;
    children: readonly {
      id: string;
      number: number;
      projectId?: string | null;
      systemState?: string;
      creatorId: string;
      assigneeId: string;
      participants: readonly { userId: string }[];
    }[];
  },
): Promise<void> {
  for (const timer of args.stoppedTimers) {
    await eventBus.emit(
      tx,
      TASK_EVENTS.TIMER_STOPPED,
      {
        taskId: args.taskId,
        number: args.taskNumber,
        audience: [timer.userId],
        entryId: timer.id,
        userId: timer.userId,
      },
      { actorId: args.actorId, aggregateType: 'task', aggregateId: args.taskId },
    );
  }
  for (const child of args.children) {
    const rawChildAudience = [
      ...new Set([child.creatorId, child.assigneeId, ...child.participants.map((p) => p.userId)]),
    ];
    const childAudience = await filterActiveTaskAudience(
      args.projects,
      {
        projectId: child.projectId ?? null,
        systemState: child.systemState ?? '',
        creatorId: child.creatorId,
        assigneeId: child.assigneeId,
        participants: child.participants,
      },
      rawChildAudience,
      tx,
    );
    await eventBus.emit(
      tx,
      TASK_EVENTS.UPDATED,
      {
        taskId: child.id,
        number: child.number,
        audience: childAudience,
        fields: ['parentId'],
        parentId: args.heirId,
        previousParentId: args.taskId,
        ...(args.heirAudience.length > 0 ? { parentAudience: [...args.heirAudience] } : {}),
      },
      { actorId: args.actorId, aggregateType: 'task', aggregateId: child.id },
    );
  }
}
