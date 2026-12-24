import { Inject, Injectable } from '@nestjs/common';
import {
  DIRECTORY_EVENTS,
  PROJECT_EVENTS,
  TASK_EVENTS,
  WORKFLOW_EVENTS,
  userActivatedPayloadSchema,
  userDeactivatedPayloadSchema,
  workflowPublishedPayloadSchema,
  type DomainEvent,
  type DomainEventHandler,
  type WorkflowPublishedPayload,
} from '@nodus/contracts';
import { z } from 'zod';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import {
  WORKFLOW_RULES_READER,
  type WorkflowRulesReader,
} from '../../workflows/ports/workflow-rules-reader.port.js';
import { TaskHoldersRepository } from './task-holders.repository.js';
import { TaskHoldersService } from './task-holders.service.js';
import { invalidateAllTaskDecidersCaches } from '../access/task-deciders.service.js';

/** Размер пачки фонового пересчёта держателей в одной транзакции (#438, W3-26). */
const BATCH_SIZE = 25;

const taskEventSchema = z.object({ taskId: z.uuid() });
const projectEventSchema = z.object({
  projectId: z.uuid(),
  fields: z.array(z.string()).optional(),
});

/** Поля проекта, изменение которых влияет на доступ, видимость или роли решающих задач. */
const PROJECT_HOLDERS_RELEVANT_FIELDS = new Set([
  'visibility',
  'managerId',
  'assistantIds',
  'participantIds',
  'status',
]);
const userUpdatedSchema = z.object({
  userId: z.uuid(),
  changedFields: z.array(z.string()).optional(),
});
const departmentUpdatedSchema = z.object({
  departmentId: z.uuid(),
  changedFields: z.array(z.string()).optional(),
});
const departmentDeletedSchema = z.object({
  departmentId: z.uuid(),
  userIds: z.array(z.uuid()).optional(),
  childDepartmentIds: z.array(z.uuid()).optional(),
});

/** Запускает транзакцию через `runRetryable` (с фолбэком на `run` для unit-моков). */
function runHoldersTx<T>(
  txRunner: TransactionRunner,
  fn: (tx: TransactionClient) => Promise<T>,
): Promise<T> {
  return typeof txRunner.runRetryable === 'function' ? txRunner.runRetryable(fn) : txRunner.run(fn);
}

/**
 * Пересчёт проекции `task_action_holders` по доменным событиям задачи (#438):
 * создание, правка полей (включая user-атрибуты), смена стадии/статуса/типа, нажатие
 * действия, переназначение, участники, удаление и события сбора отметок.
 */
@Injectable()
export class TaskHoldersHandler {
  static readonly eventTypes = [
    TASK_EVENTS.CREATED,
    TASK_EVENTS.UPDATED,
    TASK_EVENTS.STAGE_CHANGED,
    TASK_EVENTS.STATUS_CHANGED,
    TASK_EVENTS.ACTION_PRESSED,
    TASK_EVENTS.ASSIGNED,
    TASK_EVENTS.PARTICIPANTS_CHANGED,
    TASK_EVENTS.TYPE_CHANGED,
    TASK_EVENTS.DELETED,
    TASK_EVENTS.PRESS_REQUESTED,
    TASK_EVENTS.PRESS_SUBMITTED,
    TASK_EVENTS.PRESS_RETURNED,
    TASK_EVENTS.PRESS_BLOCKED,
  ] as const;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly holders: TaskHoldersService,
  ) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = taskEventSchema.safeParse(event.payload);
    if (!parsed.success) return;
    await runHoldersTx(this.txRunner, (tx) => this.holders.recompute(tx, parsed.data.taskId));
  }
}

/**
 * Публикация маршрута задачи (#438): правка кнопок, условий или `intent`
 * меняет держателей у ВСЕХ живых задач маршрута пачками по 25.
 */
@Injectable()
export class TaskHoldersPublishedHandler implements DomainEventHandler<WorkflowPublishedPayload> {
  static readonly eventType = WORKFLOW_EVENTS.PUBLISHED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly repo: TaskHoldersRepository,
    private readonly holders: TaskHoldersService,
  ) {}

  async handle(event: DomainEvent<WorkflowPublishedPayload>): Promise<void> {
    const parsed = workflowPublishedPayloadSchema.safeParse(event.payload);
    if (!parsed.success || parsed.data.category !== 'task') return;
    invalidateAllTaskDecidersCaches();
    let afterId: string | null = null;
    for (;;) {
      const batch = await this.repo.liveByWorkflowPage(parsed.data.workflowId, afterId, BATCH_SIZE);
      if (batch.length === 0) return;
      await runHoldersTx(this.txRunner, async (tx) => {
        for (const row of batch) await this.holders.recompute(tx, row.id);
      });
      afterId = batch[batch.length - 1]!.id;
      if (batch.length < BATCH_SIZE) return;
    }
  }
}

/**
 * Изменения оргструктуры (#438, ADR-0053):
 * - деактивация сотрудника — чистит его из всех держателей и сбрасывает кэш решающих;
 * - активация сотрудника — пересчитывает его задачи и маршруты с решающими;
 * - перевод сотрудника в другой отдел / смена руководителя — пересчитывает его задачи;
 * - смена руководителя/замов/родителя отдела или удаление отдела (включая перенос дочерних
 *   отделов `childDepartmentIds`) — пересчитывает живые задачи маршрутов с `decider_in`.
 */
@Injectable()
export class TaskHoldersDirectoryHandler {
  static readonly eventTypes = [
    DIRECTORY_EVENTS.USER_DEACTIVATED,
    DIRECTORY_EVENTS.USER_ACTIVATED,
    DIRECTORY_EVENTS.USER_UPDATED,
    DIRECTORY_EVENTS.DEPARTMENT_UPDATED,
    DIRECTORY_EVENTS.DEPARTMENT_DELETED,
  ] as const;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly repo: TaskHoldersRepository,
    private readonly holders: TaskHoldersService,
    @Inject(WORKFLOW_RULES_READER) private readonly rules: WorkflowRulesReader,
  ) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (event.type === DIRECTORY_EVENTS.USER_DEACTIVATED) {
      const parsed = userDeactivatedPayloadSchema.safeParse(event.payload);
      if (!parsed.success) return;
      invalidateAllTaskDecidersCaches();
      const taskIds = await this.repo.taskIdsByUser(parsed.data.userId);
      await this.recomputeIds(taskIds);
      return;
    }

    if (event.type === DIRECTORY_EVENTS.USER_ACTIVATED) {
      const parsed = userActivatedPayloadSchema.safeParse(event.payload);
      if (!parsed.success) return;
      invalidateAllTaskDecidersCaches();
      await this.recomputePaged((afterId) =>
        this.repo.liveByActorsPage([parsed.data.userId], afterId, BATCH_SIZE),
      );
      await this.recomputeDeciderWorkflows();
      return;
    }

    if (event.type === DIRECTORY_EVENTS.USER_UPDATED) {
      const parsed = userUpdatedSchema.safeParse(event.payload);
      if (!parsed.success) return;
      const changed = parsed.data.changedFields ?? [];
      if (!changed.includes('departmentId') && !changed.includes('managerId')) return;
      invalidateAllTaskDecidersCaches();
      await this.recomputePaged((afterId) =>
        this.repo.liveByActorsPage([parsed.data.userId], afterId, BATCH_SIZE),
      );
      return;
    }

    if (event.type === DIRECTORY_EVENTS.DEPARTMENT_UPDATED) {
      const parsed = departmentUpdatedSchema.safeParse(event.payload);
      if (!parsed.success) return;
      const changed = parsed.data.changedFields ?? [];
      if (
        !changed.includes('headId') &&
        !changed.includes('deputyIds') &&
        !changed.includes('parentId')
      ) {
        return;
      }
      invalidateAllTaskDecidersCaches();
      await this.recomputeDeciderWorkflows();
      return;
    }

    if (event.type === DIRECTORY_EVENTS.DEPARTMENT_DELETED) {
      const parsed = departmentDeletedSchema.safeParse(event.payload);
      if (!parsed.success) return;
      invalidateAllTaskDecidersCaches();
      const userIds = parsed.data.userIds ?? [];
      const childDepartmentIds = parsed.data.childDepartmentIds ?? [];
      if (userIds.length > 0) {
        await this.recomputePaged((afterId) =>
          this.repo.liveByActorsPage(userIds, afterId, BATCH_SIZE),
        );
      }
      // Перенос дочерних отделов к родителю меняет цепочку руководителей (`manager_of`) даже при непустом `userIds`.
      if (childDepartmentIds.length > 0 || userIds.length === 0) {
        await this.recomputeDeciderWorkflows();
      }
    }
  }

  private async recomputeDeciderWorkflows(): Promise<void> {
    const deciderTransitions = await this.rules.deciderTransitions('task');
    const workflowIds = [...new Set(deciderTransitions.map((t) => t.workflowId))];
    if (workflowIds.length === 0) return;
    await this.recomputePaged((afterId) =>
      this.repo.liveByWorkflowsPage(workflowIds, afterId, BATCH_SIZE),
    );
  }

  private async recomputeIds(taskIds: readonly string[]): Promise<void> {
    for (let i = 0; i < taskIds.length; i += BATCH_SIZE) {
      const slice = taskIds.slice(i, i + BATCH_SIZE);
      await runHoldersTx(this.txRunner, async (tx) => {
        for (const taskId of slice) await this.holders.recompute(tx, taskId);
      });
    }
  }

  private async recomputePaged(
    loadPage: (afterId: string | null) => Promise<{ id: string }[]>,
  ): Promise<void> {
    let afterId: string | null = null;
    for (;;) {
      const batch = await loadPage(afterId);
      if (batch.length === 0) return;
      await runHoldersTx(this.txRunner, async (tx) => {
        for (const row of batch) await this.holders.recompute(tx, row.id);
      });
      afterId = batch[batch.length - 1]!.id;
      if (batch.length < BATCH_SIZE) return;
    }
  }
}

/**
 * Изменения состава/ролей/видимости проекта (#438): пересчитываем держателей
 * живых задач проекта (затрагивает `project_role` решающих и секретность).
 */
@Injectable()
export class TaskHoldersProjectHandler {
  static readonly eventTypes = [
    PROJECT_EVENTS.UPDATED,
    PROJECT_EVENTS.PARTICIPANTS_CHANGED,
    PROJECT_EVENTS.ROSTER_SYNCED,
  ] as const;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly repo: TaskHoldersRepository,
    private readonly holders: TaskHoldersService,
  ) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = projectEventSchema.safeParse(event.payload);
    if (!parsed.success) return;
    // Шумовые правки проекта (название, описание, цвет и т.п.) не влияют на держателей и кэш решающих.
    if (
      event.type === PROJECT_EVENTS.UPDATED &&
      parsed.data.fields !== undefined &&
      !parsed.data.fields.some((field) => PROJECT_HOLDERS_RELEVANT_FIELDS.has(field))
    ) {
      return;
    }
    invalidateAllTaskDecidersCaches();
    let afterId: string | null = null;
    for (;;) {
      const batch = await this.repo.liveByProjectPage(parsed.data.projectId, afterId, BATCH_SIZE);
      if (batch.length === 0) return;
      await runHoldersTx(this.txRunner, async (tx) => {
        for (const row of batch) await this.holders.recompute(tx, row.id);
      });
      afterId = batch[batch.length - 1]!.id;
      if (batch.length < BATCH_SIZE) return;
    }
  }
}
