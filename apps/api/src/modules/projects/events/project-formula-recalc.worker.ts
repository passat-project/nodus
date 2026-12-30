import { Injectable, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  CALENDAR_EVENTS,
  CUSTOM_FIELD_EVENTS,
  PROJECT_EVENTS,
  type DomainEvent,
} from '@nodus/contracts';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { isWorkersDisabled } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../../core/redis/redis-connection.js';
import { ProjectFormulaDefinitionHandler } from './formula-definition.handler.js';
import { ProjectFormulaRegistryRunner } from './formula-registry-source.handler.js';
import { ProjectNodeKindFormulaHandler } from './project-node-kind-formula.handler.js';
import {
  PROJECT_FORMULA_RECALC_PREFIX,
  PROJECT_FORMULA_RECALC_QUEUE,
  type ProjectFormulaRecalcJobData,
} from './project-formula-recalc.queue.js';
import { ProjectTypeFormulaHandler } from './project-type-formula.handler.js';
import { ProjectWorkCalendarFormulaHandler } from './project-work-calendar-formula.handler.js';

/**
 * Фоновый воркер массового пересчёта формул проектов и папок (`concurrency: 1`):
 * разгружает `EventDispatcher` и защищает пул БД от параллельных тяжёлых волн.
 */
@Injectable()
export class ProjectFormulaRecalcWorker implements OnModuleInit, OnModuleDestroy {
  private connection?: Redis;
  private worker?: Worker<ProjectFormulaRecalcJobData>;

  constructor(
    private readonly runner: ProjectFormulaRegistryRunner,
    private readonly logger: PinoLogger,
    @Optional() private readonly definitionHandler?: ProjectFormulaDefinitionHandler,
    @Optional() private readonly typeFormulaHandler?: ProjectTypeFormulaHandler,
    @Optional() private readonly nodeKindFormulaHandler?: ProjectNodeKindFormulaHandler,
    @Optional() private readonly workCalendarHandler?: ProjectWorkCalendarFormulaHandler,
  ) {
    this.logger.setContext(ProjectFormulaRecalcWorker.name);
  }

  onModuleInit(): void {
    if (isWorkersDisabled()) return;
    const url = process.env.REDIS_URL;
    if (!url) return;
    this.connection = createRedisClient(
      url,
      'api:bull:project-formula-recalc:worker',
      { maxRetriesPerRequest: null },
      { heartbeat: false },
    );
    this.worker = new Worker<ProjectFormulaRecalcJobData>(
      PROJECT_FORMULA_RECALC_QUEUE,
      async (job) => this.dispatchEvent(job.data.event),
      { connection: this.connection, prefix: PROJECT_FORMULA_RECALC_PREFIX, concurrency: 1 },
    );
    this.worker.on('failed', (job, error) => {
      this.logger.warn(
        { jobId: job?.id, err: error },
        'Фоновый пересчёт формул проектов завершился с ошибкой',
      );
    });
    this.worker.on('error', (error) => {
      this.logger.warn({ err: error }, 'Ошибка воркера пересчёта формул проектов');
    });
  }

  /** Маршрутизирует фоновое событие массового пересчёта к профильному обработчику. */
  async dispatchEvent(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (event.type === CUSTOM_FIELD_EVENTS.DEFINITION_CHANGED) {
      await this.definitionHandler?.processEvent(event);
      return;
    }
    if (event.type === CALENDAR_EVENTS.WORK_CALENDAR_CHANGED) {
      await this.workCalendarHandler?.processEvent(event);
      return;
    }
    if (event.type === PROJECT_EVENTS.TYPE_CHANGED) {
      await this.typeFormulaHandler?.processEvent(event);
      return;
    }
    if (event.type === PROJECT_EVENTS.NODE_KIND_CHANGED) {
      await this.nodeKindFormulaHandler?.processEvent(event);
      return;
    }
    await this.runner.processQueuedEvent(event);
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    this.connection?.disconnect();
  }
}
