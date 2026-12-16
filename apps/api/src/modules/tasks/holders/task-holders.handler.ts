import { Inject, Injectable } from '@nestjs/common';
import {
  DIRECTORY_EVENTS,
  PROJECT_EVENTS,
  TASK_EVENTS,
  WORKFLOW_EVENTS,
  userDeactivatedPayloadSchema,
  workflowPublishedPayloadSchema,
  type DomainEvent,
  type DomainEventHandler,
  type WorkflowPublishedPayload,
} from '@nodus/contracts';
import { z } from 'zod';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import {
  WORKFLOW_RULES_READER,
  type WorkflowRulesReader,
} from '../../workflows/ports/workflow-rules-reader.port.js';
import { TaskHoldersRepository } from './task-holders.repository.js';
import { TaskHoldersService } from './task-holders.service.js';
import { invalidateAllTaskDecidersCaches } from '../access/task-deciders.service.js';

/** Размер пачки фонового пересчёта держателей в одной транзакции (#438). */
const BATCH_SIZE = 100;

const taskEventSchema = z.object({ taskId: z.uuid() });
const projectEventSchema = z.object({ projectId: z.uuid() });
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
});

/**
 * Пересчёт проекции `task_action_holders` по доменным событиям задачи (#438):
 * создание, правка полей (включая user-атрибуты), смена стадии/типа, нажатие
 * действия, переназначение, участники, удаление и события сбора отметок.
 */
@Injectable()
export class TaskHoldersHandler {
  static readonly eventTypes = [
    TASK_EVENTS.CREATED,
    TASK_EVENTS.UPDATED,
    TASK_EVENTS.STAGE_CHANGED,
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
    await this.txRunner.run((tx) => this.holders.recompute(tx, parsed.data.taskId));
  }
}

/**
 * Публикация маршрута задачи (#438): правка кнопок, условий или `intent`
 * меняет держателей у ВСЕХ живых задач маршрута пачками по 100.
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
      await this.txRunner.run(async (tx) => {
        for (const row of batch) await this.holders.recompute(tx, row.id);
      });
      afterId = batch[batch.length - 1]!.id;
      if (batch.length < BATCH_SIZE) return;
    }
  }
}

/**
 * Изменения оргструктуры (#438, ADR-0053):
 * - деактивация сотрудника — чистит его из всех держателей;
 * - перевод сотрудника в другой отдел / смена руководителя — пересчитывает его задачи;
 * - смена руководителя/замов/родителя отдела или удаление отдела — пересчитывает
 *   живые задачи маршрутов с `decider_in` (где участвует `manager_of`).
 */
@Injectable()
export class TaskHoldersDirectoryHandler {
  static readonly eventTypes = [
    DIRECTORY_EVENTS.USER_DEACTIVATED,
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
      const taskIds = await this.repo.taskIdsByUser(parsed.data.userId);
      await this.recomputeIds(taskIds);
      return;
    }

    if (event.type === DIRECTORY_EVENTS.USER_UPDATED) {
      const parsed = userUpdatedSchema.safeParse(event.payload);
      if (!parsed.success) return;
      const changed = parsed.data.changedFields ?? [];
      if (!changed.includes('departmentId') && !changed.includes('managerId')) return;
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
      await this.recomputeDeciderWorkflows();
      return;
    }

    if (event.type === DIRECTORY_EVENTS.DEPARTMENT_DELETED) {
      const parsed = departmentDeletedSchema.safeParse(event.payload);
      if (!parsed.success) return;
      if (parsed.data.userIds && parsed.data.userIds.length > 0) {
        await this.recomputePaged((afterId) =>
          this.repo.liveByActorsPage(parsed.data.userIds!, afterId, BATCH_SIZE),
        );
      } else {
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
      await this.txRunner.run(async (tx) => {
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
      await this.txRunner.run(async (tx) => {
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
    invalidateAllTaskDecidersCaches();
    let afterId: string | null = null;
    for (;;) {
      const batch = await this.repo.liveByProjectPage(parsed.data.projectId, afterId, BATCH_SIZE);
      if (batch.length === 0) return;
      await this.txRunner.run(async (tx) => {
        for (const row of batch) await this.holders.recompute(tx, row.id);
      });
      afterId = batch[batch.length - 1]!.id;
      if (batch.length < BATCH_SIZE) return;
    }
  }
}
