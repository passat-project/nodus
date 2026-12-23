import { TASK_EVENTS } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import { timerMinutesOf } from '../time/timer-math.js';
import { filterSecretProjectAudience } from './task-project-move.guard.js';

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
  const activeDirectIds = parent.systemState !== 'closed' ? raw : [];
  return projects
    ? filterSecretProjectAudience(projects, parent.projectId, raw, tx, activeDirectIds)
    : raw;
}

/** Переносит `time_entries.project_id` вслед за задачей при смене проекта (#1454). */
export async function syncTaskTimeEntriesProject(
  tx: TransactionClient,
  taskId: string,
  projectId: string | null,
): Promise<void> {
  await tx.timeEntry.updateMany({ where: { taskId }, data: { projectId } });
}

/** Останавливает все открытые таймеры мягко удалённой задачи (#1454), чтобы они не
 *  продолжали тикать невидимо и не дописывали фантомные часы при следующем старте. */
export async function stopTaskRunningTimers(
  tx: TransactionClient,
  taskId: string,
  now: Date,
): Promise<{ id: string; userId: string }[]> {
  const running = await tx.timeEntry.findMany({
    where: { taskId, method: 'timer', endedAt: null },
    select: { id: true, userId: true, startedAt: true, pausedAt: true, accumulatedSeconds: true },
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
    await tx.timeEntry.update({
      where: { id: entry.id },
      data: { endedAt: now, pausedAt: null, minutes },
    });
    stopped.push({ id: entry.id, userId: entry.userId });
  }
  return stopped;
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
    const activeDirectIds = child.systemState !== 'closed' ? rawChildAudience : [];
    const childAudience = args.projects
      ? await filterSecretProjectAudience(
          args.projects,
          child.projectId,
          rawChildAudience,
          tx,
          activeDirectIds,
        )
      : rawChildAudience;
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
