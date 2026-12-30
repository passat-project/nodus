import { Injectable, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  CALENDAR_EVENTS,
  CUSTOM_FIELD_EVENTS,
  PROJECT_EVENTS,
  TASK_EVENTS,
  type DomainEvent,
} from '@nodus/contracts';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { isWorkersDisabled } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../../core/redis/redis-connection.js';
import {
  TaskCreatedFormulaSourceHandler,
  TaskDeletedFormulaSourceHandler,
  TaskRelationFormulaHandler,
  TaskSystemFieldRunner,
  TaskTypeFormulaHandler,
} from './formula-lifecycle.handler.js';
import { TaskFormulaDefinitionHandler } from './formula-recalc.handler.js';
import { TaskWorkCalendarFormulaHandler } from './formula-work-calendar.handler.js';
import { TaskFormulaRegistryRunner } from './formula-registry-source.handler.js';
import {
  TaskFormulaNodeDeletedSourceHandler,
  TaskFormulaNodeSourceHandler,
  TaskFormulaProjectSourceHandler,
  TaskFormulaTreeRunner,
} from './formula-source-recalc.handler.js';
import {
  TASK_FORMULA_RECALC_PREFIX,
  TASK_FORMULA_RECALC_QUEUE,
  type TaskFormulaRecalcJobData,
} from './task-formula-recalc.queue.js';

/**
 * Фоновый воркер массового пересчёта формул задач (#1431, W3-27):
 * вынесен в отдельный файл от `TaskFormulaRecalcQueue`, чтобы граф ESM-импортов
 * оставался ацикличным (`worker → handler → queue`).
 * `concurrency: 1` защищает пул БД от параллельных тяжёлых волн пересчёта.
 */
@Injectable()
export class TaskFormulaRecalcWorker implements OnModuleInit, OnModuleDestroy {
  private connection?: Redis;
  private worker?: Worker<TaskFormulaRecalcJobData>;

  constructor(
    private readonly handler: TaskFormulaDefinitionHandler,
    private readonly logger: PinoLogger,
    @Optional() private readonly registryRunner?: TaskFormulaRegistryRunner,
    @Optional() private readonly projectSource?: TaskFormulaProjectSourceHandler,
    @Optional() private readonly nodeSource?: TaskFormulaNodeSourceHandler,
    @Optional() private readonly treeRunner?: TaskFormulaTreeRunner,
    @Optional() private readonly nodeDeletedSource?: TaskFormulaNodeDeletedSourceHandler,
    @Optional() private readonly relationHandler?: TaskRelationFormulaHandler,
    @Optional() private readonly createdSource?: TaskCreatedFormulaSourceHandler,
    @Optional() private readonly deletedSource?: TaskDeletedFormulaSourceHandler,
    @Optional() private readonly systemFieldRunner?: TaskSystemFieldRunner,
    @Optional() private readonly typeHandler?: TaskTypeFormulaHandler,
    @Optional() private readonly workCalendarHandler?: TaskWorkCalendarFormulaHandler,
  ) {
    this.logger.setContext(TaskFormulaRecalcWorker.name);
  }

  onModuleInit(): void {
    if (isWorkersDisabled()) return;
    const url = process.env.REDIS_URL;
    if (!url) return;
    this.connection = createRedisClient(
      url,
      'api:bull:task-formula-recalc:worker',
      { maxRetriesPerRequest: null },
      { heartbeat: false },
    );
    this.worker = new Worker<TaskFormulaRecalcJobData>(
      TASK_FORMULA_RECALC_QUEUE,
      async (job) => {
        await this.dispatchJob(job.data.event);
      },
      { connection: this.connection, prefix: TASK_FORMULA_RECALC_PREFIX, concurrency: 1 },
    );
    this.worker.on('failed', (job, error) => {
      this.logger.warn(
        { jobId: job?.id, err: error },
        'Фоновый массовый пересчёт формул задач завершился с ошибкой',
      );
    });
    this.worker.on('error', (error) => {
      this.logger.warn({ err: error }, 'Ошибка воркера массового пересчёта формул задач');
    });
  }

  /** Маршрутизирует событие очереди в профильный обработчик пересчёта формул задач. */
  async dispatchJob(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    switch (event.type) {
      case CUSTOM_FIELD_EVENTS.DEFINITION_CHANGED:
        await this.handler.processEvent(event);
        return;
      case CALENDAR_EVENTS.WORK_CALENDAR_CHANGED:
        await this.workCalendarHandler?.processEvent(event);
        return;
      case PROJECT_EVENTS.UPDATED:
        if (this.projectSource) {
          await this.projectSource.processEvent(event);
        } else {
          await this.registryRunner?.processQueuedEvent(event);
        }
        return;
      case PROJECT_EVENTS.NODE_UPDATED:
        await this.nodeSource?.processEvent(event);
        return;
      case PROJECT_EVENTS.NODE_CREATED:
      case PROJECT_EVENTS.NODE_MOVED:
        await this.treeRunner?.processEvent(event);
        return;
      case PROJECT_EVENTS.NODE_DELETED:
        // Одно событие `project.node_deleted` обслуживает и дерево проекта, и ссылки на папку.
        await this.treeRunner?.processEvent(event);
        await this.nodeDeletedSource?.processEvent(event);
        return;
      case TASK_EVENTS.RELATION_CHANGED:
        await this.relationHandler?.processEvent(event);
        return;
      case TASK_EVENTS.CREATED:
        await this.createdSource?.processEvent(event);
        return;
      case TASK_EVENTS.DELETED:
        await this.deletedSource?.processEvent(event);
        return;
      case TASK_EVENTS.STAGE_CHANGED:
      case TASK_EVENTS.ASSIGNED:
        await this.systemFieldRunner?.processEvent(event);
        return;
      case TASK_EVENTS.TYPE_CHANGED:
        if (this.typeHandler) {
          await this.typeHandler.processEvent(event);
        } else {
          await this.registryRunner?.processQueuedEvent(event);
        }
        return;
      default:
        await this.registryRunner?.processQueuedEvent(event);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    this.connection?.disconnect();
  }
}
