import { ErrorCode } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import { actorRoles } from '../access/task-access.js';
import { ALL_PROJECT_ROLES } from '../tasks/task-project-move.guard.js';
import { stopOpenTimersForTaskUsers } from './task-timer-stop.helper.js';

/** Срез задачи, достаточный для проверки допустимости запуска/возобновления таймера (#1974). */
export interface TimerStageTarget {
  systemState: string;
  workflowId?: string | null;
}

/** Срез задачи для безопасного автостопа открытых таймеров при смене стадии (#1974). */
export interface LeaveActiveTimerTask {
  id: string;
  projectId?: string | null;
  systemState: string;
  confidential?: boolean;
  creatorId?: string;
  assigneeId?: string;
  participants?: readonly { userId: string; role: string }[];
}

/**
 * Проверяет, допустим ли живой таймер (старт или возобновление после паузы)
 * для задачи в её текущем системном состоянии стадии (#1974):
 * - `active` («В работе») — разрешён всегда;
 * - `done` («На проверке») и `closed` («Закрыта») — запрещён всегда (ручной ввод не ограничен);
 * - `backlog` («Ожидание») и `paused` («Пауза») — запрещён, если в маршруте задачи
 *   есть хотя бы одна неархивная стадия `active`; если маршрут вообще не содержит
 *   стадий `active`, таймер разрешается в открытых стадиях.
 */
export async function assertTimerStageAllowed(
  tx: TransactionClient,
  task: TimerStageTarget,
): Promise<void> {
  const state = task.systemState;
  // Защита упрощённых юнит-фикстур без `systemState`: в реальной БД колонка NOT NULL.
  if (!state || state === 'active') return;
  if (state === 'done' || state === 'closed') {
    throw new DomainException(
      ErrorCode.TASK_TIMER_STAGE_NOT_ACTIVE,
      'Timer requires active task stage',
    );
  }
  if (state === 'backlog' || state === 'paused') {
    const hasActiveStage = await workflowHasActiveStage(tx, task.workflowId);
    if (hasActiveStage) {
      throw new DomainException(
        ErrorCode.TASK_TIMER_STAGE_NOT_ACTIVE,
        'Timer requires active task stage',
      );
    }
  }
}

/**
 * Проверяет наличие неархивной стадии с `systemState = 'active'` в маршруте задачи.
 * Если `workflowId` не передан или клиент БД не поддерживает `workflowStage` (мок),
 * по умолчанию считает, что стадия «В работе» в маршруте существует (fail-closed).
 */
export async function workflowHasActiveStage(
  tx: TransactionClient,
  workflowId: string | null | undefined,
): Promise<boolean> {
  if (!workflowId || typeof tx.workflowStage?.findFirst !== 'function') {
    return true;
  }
  const stage = await tx.workflowStage.findFirst({
    where: { workflowId, systemState: 'active', archivedAt: null },
    select: { id: true },
  });
  return stage !== null;
}

/** Проверяет, является ли пользователь прямым участником задачи (постановщик, исполнитель, соисполнитель, наблюдатель). */
function isDirectTaskParticipant(task: LeaveActiveTimerTask, userId: string): boolean {
  if (!task.creatorId && !task.assigneeId && !task.participants?.length) return false;
  return (
    actorRoles(
      {
        creatorId: task.creatorId ?? '',
        assigneeId: task.assigneeId ?? '',
        participants: task.participants ?? [],
      },
      userId,
    ).size > 0
  );
}

/**
 * Автоматически останавливает и сохраняет все открытые таймеры по задаче, когда она
 * покидает статус «В работе» (`active` → `paused`/`backlog`/`done`/`closed`) либо
 * переводится в проверку/закрытие (`done`/`closed`) (#1974).
 *
 * Fail-closed защита от утечки метаданных (`hidden: true`, W3-20):
 * - если задача привязана к проекту и `ProjectReader` недоступен или проект не `open`:
 *   при `closed` все не-члены проекта получают `hidden: true`; при прочих переходах
 *   пользователи вне проекта И вне прямых участников задачи получают `hidden: true`;
 * - для конфиденциальной задачи (`confidential: true`) пользователи вне прямых участников
 *   получают `hidden: true` на любом переходе.
 * Advisory-блокировки пользователей берутся заранее в порядке `userId ASC` до разделения батчей.
 */
export async function stopOpenTimersOnLeaveActive(
  tx: TransactionClient,
  deps: { eventBus: EventBus; projects?: ProjectReader },
  task: LeaveActiveTimerTask,
  targetSystemState: string,
  actorId: string | null,
): Promise<void> {
  if (
    targetSystemState === 'active' ||
    (task.systemState !== 'active' &&
      targetSystemState !== 'done' &&
      targetSystemState !== 'closed')
  ) {
    return;
  }
  if (typeof tx.timeEntry?.findMany !== 'function') return;
  const openTimers = await tx.timeEntry.findMany({
    where: { taskId: task.id, method: 'timer', endedAt: null },
    select: { userId: true },
  });
  if (openTimers.length === 0) return;
  const allUsers = [...new Set(openTimers.map((entry) => entry.userId))].sort();

  let secretProject = false;
  let projectMembers = new Set<string>();
  if (task.projectId) {
    const canReadProject =
      deps.projects &&
      typeof deps.projects.visibilityOf === 'function' &&
      typeof deps.projects.usersWithRoles === 'function';
    if (!canReadProject) {
      // Fail-closed: без ProjectReader для проектной задачи не раскрываем её метаданные внешним.
      secretProject = true;
    } else {
      const visibility = await deps.projects!.visibilityOf(task.projectId, tx);
      if (visibility !== 'open') {
        secretProject = true;
        projectMembers = new Set(
          await deps.projects!.usersWithRoles(task.projectId, ALL_PROJECT_ROLES, tx),
        );
      }
    }
  }

  const hiddenUsers: string[] = [];
  const visibleUsers: string[] = [];
  for (const uid of allUsers) {
    const isDirect = isDirectTaskParticipant(task, uid);
    const hideByConfidential = task.confidential === true && !isDirect;
    const hideBySecretProject =
      secretProject &&
      (targetSystemState === 'closed'
        ? !projectMembers.has(uid)
        : !projectMembers.has(uid) && !isDirect);
    if (hideByConfidential || hideBySecretProject) {
      hiddenUsers.push(uid);
    } else {
      visibleUsers.push(uid);
    }
  }

  // Забираем пользовательские блокировки в едином порядке `userId ASC` до разделения батчей.
  if (hiddenUsers.length > 0 && visibleUsers.length > 0) {
    for (const uid of allUsers) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('nodus:timer:' || ${uid}))`;
    }
  }
  if (hiddenUsers.length > 0) {
    await stopOpenTimersForTaskUsers(
      tx,
      { eventBus: deps.eventBus, projects: deps.projects, alreadyLockedTask: true, hidden: true },
      task.id,
      hiddenUsers,
      actorId,
    );
  }
  if (visibleUsers.length > 0) {
    await stopOpenTimersForTaskUsers(
      tx,
      { eventBus: deps.eventBus, projects: deps.projects, alreadyLockedTask: true, hidden: false },
      task.id,
      visibleUsers,
      actorId,
    );
  }
}
