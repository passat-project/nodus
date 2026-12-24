import { Injectable } from '@nestjs/common';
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

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { ProjectHoldersRepository } from './project-holders.repository.js';
import { ProjectHoldersService } from './project-holders.service.js';

const BATCH_SIZE = 20;
const projectEventSchema = z.object({ projectId: z.uuid() });

/**
 * Пересчёт проекции `project_action_holders` по доменным событиям проекта и задач (#1416):
 * создание, правка полей/руководства/архива, смена стадии, состав, папки, задачи и правка схемы.
 */
@Injectable()
export class ProjectHoldersHandler {
  static readonly eventTypes = [
    PROJECT_EVENTS.CREATED,
    PROJECT_EVENTS.UPDATED,
    PROJECT_EVENTS.STAGE_CHANGED,
    PROJECT_EVENTS.ACTION_PRESSED,
    PROJECT_EVENTS.PARTICIPANTS_CHANGED,
    PROJECT_EVENTS.ROSTER_SYNCED,
    PROJECT_EVENTS.SCHEME_UPDATED,
    PROJECT_EVENTS.NODE_CREATED,
    PROJECT_EVENTS.NODE_DELETED,
    TASK_EVENTS.CREATED,
    TASK_EVENTS.DELETED,
  ] as const;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly holders: ProjectHoldersService,
  ) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = projectEventSchema.safeParse(event.payload);
    if (!parsed.success) return;
    await this.txRunner.run((tx) => this.holders.recompute(tx, parsed.data.projectId));
  }
}

/**
 * Публикация маршрута проекта (#1416): обновляет держателей для всех живых
 * проектов маршрута пачками по 20.
 */
@Injectable()
export class ProjectHoldersPublishedHandler implements DomainEventHandler<WorkflowPublishedPayload> {
  static readonly eventType = WORKFLOW_EVENTS.PUBLISHED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly repo: ProjectHoldersRepository,
    private readonly holders: ProjectHoldersService,
  ) {}

  async handle(event: DomainEvent<WorkflowPublishedPayload>): Promise<void> {
    const parsed = workflowPublishedPayloadSchema.safeParse(event.payload);
    if (!parsed.success || parsed.data.category !== 'project') return;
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
 * Деактивация и повторная активация сотрудника (#1416): пересчитывает держателей
 * затронутых проектов в детерминированном порядке `projectId ASC` чанками ≤20.
 */
@Injectable()
export class ProjectHoldersDirectoryHandler {
  static readonly eventTypes = [
    DIRECTORY_EVENTS.USER_DEACTIVATED,
    DIRECTORY_EVENTS.USER_ACTIVATED,
  ] as const;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly repo: ProjectHoldersRepository,
    private readonly holders: ProjectHoldersService,
  ) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const isActivated = event.type === DIRECTORY_EVENTS.USER_ACTIVATED;
    const parsed = isActivated
      ? userActivatedPayloadSchema.safeParse(event.payload)
      : userDeactivatedPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const projectIds = isActivated
      ? typeof this.repo.liveProjectIdsForUser === 'function'
        ? await this.repo.liveProjectIdsForUser(parsed.data.userId)
        : []
      : await this.repo.projectIdsByUser(parsed.data.userId);
    const ordered = [...new Set(projectIds)].sort();
    for (let i = 0; i < ordered.length; i += BATCH_SIZE) {
      const batch = ordered.slice(i, i + BATCH_SIZE);
      await this.txRunner.run(async (tx) => {
        for (const projectId of batch) await this.holders.recompute(tx, projectId);
      });
    }
  }
}
