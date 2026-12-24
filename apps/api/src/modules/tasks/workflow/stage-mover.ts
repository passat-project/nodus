import { Inject, Injectable, Optional } from '@nestjs/common';
import { isCompletedState, isFinalState, TASK_EVENTS } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import type {
  WorkflowEntityStage,
  WorkflowStageChangeCause,
  WorkflowStageChangeMeta,
} from '../../../core/ports/workflow-entity.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { audienceIds } from '../access/task-access.js';
import { invalidateAllTaskDecidersCaches } from '../access/task-deciders.service.js';
import { ALL_PROJECT_ROLES, filterActiveTaskAudience } from '../tasks/task-project-move.guard.js';
import { TasksRepository } from '../tasks/tasks.repository.js';
import { stopOpenTimersForTaskUsers } from '../time/task-timer-stop.helper.js';

export interface MovableTask {
  id: string;
  number: number;
  /** Название задачи на момент перехода (#1626): пробрасывается в stage_changed для уведомлений. */
  title?: string | null;
  projectId?: string | null;
  stageId: string;
  systemState: string;
  creatorId: string;
  assigneeId: string;
  /** Родитель подзадачи (#1441): пробрасывается в `stage_changed` для снятия замочка родителя в реальном времени. */
  parentId?: string | null;
  completedAt: Date | null;
  resultIssuedAt?: Date | null;
  participants: { userId: string; role: string }[];
}

/** Почему меняется стадия (поле `cause` события stage_changed). */
export type StageChangeCause = WorkflowStageChangeCause;

/**
 * Общий доменный помощник смены стадии задачи (#378, спека фазы 3): правила
 * completedAt, автоперемещение «Моего плана» и события — в ОДНОЙ точке для
 * кнопок маршрута, фонового переноса публикации, смены типа и пересчёта
 * группы статуса (иначе — копии правил). Завершение — только вход в «Итог»
 * (фаза final, ADR-0020 дополнение 2): «Утверждение» (review) не ставит
 * completedAt и не шлёт task.completed. Вызывается ТОЛЬКО внутри
 * транзакции вызывающего сервиса.
 */
@Injectable()
export class StageMover {
  constructor(
    private readonly tasks: TasksRepository,
    private readonly eventBus: EventBus,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
  ) {}

  /** Смена стадии без проверок маршрута (вызывающий уже проверил).
   *  `meta` — общий тип движка (#380): типы сходятся TS-ом, а не глазами. */
  async apply(
    tx: TransactionClient,
    task: MovableTask,
    target: WorkflowEntityStage,
    actorId: string | null,
    meta: WorkflowStageChangeMeta,
    hooks?: { resolveRoleActionUserIds?: () => Promise<string[]> },
  ): Promise<void> {
    const stateChanged = target.systemState !== task.systemState;
    const now = new Date();
    const resultIssuedAt =
      target.isResultIssued === undefined
        ? undefined
        : target.isResultIssued
          ? (task.resultIssuedAt ?? now)
          : null;
    await this.tasks.moveToStage(tx, task.id, {
      stageId: target.id,
      stageOrder: await this.tasks.stageKeyAt(tx, target.id, 0, task.id),
      ...this.stateFields(task, target.systemState, now),
      ...(resultIssuedAt !== undefined ? { resultIssuedAt } : {}),
    });
    // При закрытии задачи в секретном проекте внешние участники теряют доступ —
    // останавливаем их открытые таймеры в той же транзакции (W3-20).
    if (target.systemState === 'closed') {
      await this.stopExternalSecretProjectTimers(tx, task, actorId);
    }
    // Точечный post-commit сброс кэша новых решающих (без thrashing всех 170 сотрудников и workflow_migration, #1616).
    if (meta.cause !== 'workflow_migration' && meta.deciderIds?.length) {
      invalidateAllTaskDecidersCaches(meta.deciderIds);
    }
    const resolvedRoleActionUserIds = meta.roleActionUserIds?.length
      ? [...meta.roleActionUserIds]
      : hooks?.resolveRoleActionUserIds
        ? (await hooks.resolveRoleActionUserIds()).slice(0, 200)
        : [];
    const audience = await filterActiveTaskAudience(
      this.projects,
      {
        projectId: task.projectId ?? null,
        systemState: target.systemState,
        creatorId: task.creatorId,
        assigneeId: task.assigneeId,
        participants: task.participants,
      },
      audienceIds(task),
      tx,
    );
    const base = { taskId: task.id, number: task.number, audience };
    const parentAudience =
      task.parentId && typeof this.tasks.parentAudienceIds === 'function'
        ? await this.tasks.parentAudienceIds(tx, task.parentId)
        : [];
    const meta2 = { actorId, aggregateType: 'task', aggregateId: task.id };
    // Регресс #428: движок передаёт `overriddenGates`/`overrideReason`, а
    // помощник читал чужие имена — обход гейта терялся в событии.
    const overridden = meta.overriddenGates?.length ? meta.overriddenGates : undefined;
    // Прежний ответственный (#741): блок перехода в чате пишется, даже если
    // этот самый переход снял нажавшего с состава беседы — в момент нажатия
    // он участником был. `from` — `unknown`: берём только строку (uuid).
    const previousAssignee = meta.fieldChanges?.assignee?.from;
    await this.eventBus.emit(
      tx,
      TASK_EVENTS.STAGE_CHANGED,
      {
        ...base,
        ...(task.title ? { title: task.title } : {}),
        fromStageId: task.stageId,
        toStageId: target.id,
        toStageName: target.name,
        fromState: task.systemState,
        toState: target.systemState,
        toStageOutcome: target.outcome as 'success' | 'cancelled' | 'rejected' | null,
        transitionId: meta.transitionId,
        creatorId: task.creatorId,
        assigneeId: task.assigneeId,
        ...(task.parentId ? { parentId: task.parentId } : {}),
        ...(parentAudience.length > 0 ? { parentAudience } : {}),
        ...(meta.automation ? { automation: true } : {}),
        ...(typeof previousAssignee === 'string' ? { previousAssigneeId: previousAssignee } : {}),
        coexecutorIds: task.participants
          .filter((p) => p.role === 'coexecutor')
          .map((p) => p.userId),
        cause: meta.cause,
        ...(overridden ? { overriddenGates: overridden, reason: meta.overrideReason } : {}),
        // Блок перехода в чате (#380): длины — лимиты контракта события.
        ...(meta.recordId ? { recordId: meta.recordId } : {}),
        ...(meta.transitionName ? { transitionName: meta.transitionName.slice(0, 32) } : {}),
        ...(meta.fromStageName ? { fromStageName: meta.fromStageName.slice(0, 40) } : {}),
        ...(meta.comment ? { comment: meta.comment.slice(0, 2000) } : {}),
        ...(meta.commentLabel ? { commentLabel: meta.commentLabel.slice(0, 60) } : {}),
        ...(meta.result ? { result: meta.result } : {}),
        ...(meta.deciderIds?.length ? { deciderIds: [...meta.deciderIds] } : {}),
        ...(resolvedRoleActionUserIds.length > 0
          ? { roleActionUserIds: resolvedRoleActionUserIds }
          : {}),
      },
      meta2,
    );
    if (stateChanged) await this.afterStateChange(tx, task, target.systemState, actorId);
    // Выполнена: вход в «Итог» с исходом «выполнена» из незавершённого
    // (из работы или с утверждения); отмена — только stage_changed с
    // toStageOutcome: cancelled.
    const completes =
      isCompletedState(target.systemState, target.outcome) && !isFinalState(task.systemState);
    if (completes) {
      await this.eventBus.emit(
        tx,
        TASK_EVENTS.COMPLETED,
        { ...base, toState: target.systemState, stageName: target.name, creatorId: task.creatorId },
        meta2,
      );
    }
  }

  /** Стадия сменила группу (публикация маршрута): задача остаётся в своей
   *  стадии, пересчитываются состояние, completedAt и «Мой план». */
  async restate(tx: TransactionClient, task: MovableTask, systemState: string): Promise<void> {
    if (task.systemState === systemState) return;
    await this.tasks.setState(tx, task.id, this.stateFields(task, systemState));
    if (systemState === 'closed') {
      await this.stopExternalSecretProjectTimers(tx, task, null);
    }
    await this.afterStateChange(tx, task, systemState, null);
  }

  /** Останавливает открытые таймеры всех внешних (не входящих в секретный проект) пользователей
   *  по фактическим записям `time_entries` при переводе задачи в `closed` (`apply` и `restate`, W3-20). */
  private async stopExternalSecretProjectTimers(
    tx: TransactionClient,
    task: MovableTask,
    actorId: string | null,
  ): Promise<void> {
    if (
      !task.projectId ||
      !this.projects ||
      typeof tx.timeEntry?.findMany !== 'function' ||
      typeof this.projects.visibilityOf !== 'function' ||
      typeof this.projects.usersWithRoles !== 'function'
    ) {
      return;
    }
    const visibility = await this.projects.visibilityOf(task.projectId, tx);
    if (visibility === 'open') return;
    const openTimers = await tx.timeEntry.findMany({
      where: { taskId: task.id, method: 'timer', endedAt: null },
      select: { userId: true },
    });
    if (openTimers.length === 0) return;
    const projectMembers = new Set(
      await this.projects.usersWithRoles(task.projectId, ALL_PROJECT_ROLES, tx),
    );
    const externalUsers = [...new Set(openTimers.map((entry) => entry.userId))].filter(
      (uid) => !projectMembers.has(uid),
    );
    if (externalUsers.length === 0) return;
    await stopOpenTimersForTaskUsers(
      tx,
      { eventBus: this.eventBus, projects: this.projects, alreadyLockedTask: true, hidden: true },
      task.id,
      externalUsers,
      actorId,
    );
  }

  /** completedAt — момент входа в «Итог»: ставится при входе, сохраняется
   *  между итогами (отменена ↔ выполнена), снимается при выходе. */
  private stateFields(task: MovableTask, systemState: string, now: Date = new Date()) {
    const stayedFinal = isFinalState(task.systemState) && task.completedAt !== null;
    return {
      systemState,
      ...(systemState !== task.systemState ? { stateChangedAt: now } : {}),
      completedAt: isFinalState(systemState) ? (stayedFinal ? task.completedAt : now) : null,
    };
  }

  private async afterStateChange(
    tx: TransactionClient,
    task: MovableTask,
    systemState: string,
    actorId: string | null,
  ): Promise<void> {
    const audience = await filterActiveTaskAudience(
      this.projects,
      {
        projectId: task.projectId ?? null,
        systemState,
        creatorId: task.creatorId,
        assigneeId: task.assigneeId,
        participants: task.participants,
      },
      audienceIds(task),
      tx,
    );
    const base = { taskId: task.id, number: task.number, audience };
    const parentAudience =
      task.parentId && typeof this.tasks.parentAudienceIds === 'function'
        ? await this.tasks.parentAudienceIds(tx, task.parentId)
        : [];
    const meta = { actorId, aggregateType: 'task', aggregateId: task.id };
    await this.eventBus.emit(
      tx,
      TASK_EVENTS.STATUS_CHANGED,
      {
        ...base,
        fromState: task.systemState,
        toState: systemState,
        ...(task.parentId ? { parentId: task.parentId } : {}),
        ...(parentAudience.length > 0 ? { parentAudience } : {}),
      },
      meta,
    );
  }
}
