import { Injectable } from '@nestjs/common';
import {
  DIRECTORY_EVENTS,
  PROJECT_EVENTS,
  WORKFLOW_EVENTS,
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

const BATCH_SIZE = 100;
const projectEventSchema = z.object({ projectId: z.uuid() });

/**
 * Пересчёт проекции `project_action_holders` по доменным событиям проекта (#1416):
 * создание, правка полей/руководства/архива, смена стадии, состав и правка схемы.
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
 * проектов маршрута пачками по 100.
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
 * Деактивация сотрудника (#1416): снимает уволенного из держателей проектов.
 */
@Injectable()
export class ProjectHoldersDirectoryHandler {
  static readonly eventType = DIRECTORY_EVENTS.USER_DEACTIVATED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly repo: ProjectHoldersRepository,
    private readonly holders: ProjectHoldersService,
  ) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = userDeactivatedPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const projectIds = await this.repo.projectIdsByUser(parsed.data.userId);
    if (projectIds.length === 0) return;
    await this.txRunner.run(async (tx) => {
      for (const projectId of projectIds) await this.holders.recompute(tx, projectId);
    });
  }
}
