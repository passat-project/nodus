import { forwardRef, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  ErrorCode,
  WORKFLOW_EVENTS,
  type DomainEvent,
  type DomainEventHandler,
  type WorkflowPublishedPayload,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  WORKFLOW_PRESS_HOSTS,
  type PressCategory,
  type WorkflowPressHosts,
} from '../../../core/ports/workflow-press-host.port.js';
import {
  WORKFLOW_PRESS_READER,
  type WorkflowPressReader,
} from '../ports/workflow-press-reader.port.js';
import { PressMaintenanceJob } from './press-maintenance.job.js';
import { PressRoundsService } from './press-rounds.service.js';

/**
 * Публикация маршрута (#434, Б1; #463): записи категории, уже стоящие в
 * стадиях с коллективной кнопкой, получают раунд сбора — с уведомлением
 * участников. Массовый обход выносится в BullMQ (`PressMaintenanceJob`),
 * чтобы не блокировать цикл `EventDispatcher`.
 */
@Injectable()
export class WorkflowPublishedPressHandler implements DomainEventHandler<WorkflowPublishedPayload> {
  static readonly eventType = WORKFLOW_EVENTS.PUBLISHED;

  private readonly logger = new Logger(WorkflowPublishedPressHandler.name);

  constructor(
    private readonly txRunner: TransactionRunner,
    @Inject(WORKFLOW_PRESS_HOSTS) private readonly hosts: WorkflowPressHosts,
    private readonly press: PressRoundsService,
    @Inject(WORKFLOW_PRESS_READER) private readonly reader: WorkflowPressReader,
    @Optional()
    @Inject(forwardRef(() => PressMaintenanceJob))
    private readonly maintenance?: PressMaintenanceJob,
  ) {}

  async handle(event: DomainEvent<WorkflowPublishedPayload>): Promise<void> {
    const { workflowId, category } = event.payload;
    if (category !== 'task' && category !== 'letter') return;
    if (!this.hosts.has(category)) return;
    if (this.maintenance?.isReady) {
      await this.maintenance.enqueueWorkflowPublished(workflowId, category, event.id);
      return;
    }
    await this.processWorkflowPublished(workflowId, category);
  }

  /** Запускает раунды сбора для записей опубликованного маршрута (вызывается из BullMQ или напрямую). */
  async processWorkflowPublished(workflowId: string, category: PressCategory): Promise<void> {
    if (!this.hosts.has(category)) return;
    const host = this.hosts.get(category);
    const stageIds = await this.reader.pressStageIds(workflowId);
    const recordIds = await host.liveIdsInStages(workflowId, stageIds);
    if (recordIds.length === 0) return;
    this.logger.log(`Публикация ${workflowId}: старт сбора для ${recordIds.length} записей`);
    const runTx =
      typeof this.txRunner.runRetryable === 'function'
        ? this.txRunner.runRetryable.bind(this.txRunner)
        : this.txRunner.run.bind(this.txRunner);
    for (const recordId of recordIds) {
      try {
        await runTx((tx) =>
          this.press.ensureForStage(tx, category, recordId, { notify: true, actorId: null }),
        );
      } catch (error) {
        // Запись могла быть удалена между чтением списка и открытием транзакции.
        if (
          (error instanceof DomainException && error.code === ErrorCode.NOT_FOUND) ||
          (typeof error === 'object' &&
            error !== null &&
            (error as { code?: unknown }).code === 'P2025')
        ) {
          continue;
        }
        throw error;
      }
    }
  }
}
