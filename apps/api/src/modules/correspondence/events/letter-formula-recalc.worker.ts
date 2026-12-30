import { Injectable, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  CALENDAR_EVENTS,
  CUSTOM_FIELD_EVENTS,
  PROJECT_EVENTS,
  TASK_EVENTS,
} from '@nodus/contracts';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { isWorkersDisabled } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../../core/redis/redis-connection.js';
import { LetterFormulaDefinitionHandler } from './letter-formula-recalc.handler.js';
import { LetterWorkCalendarFormulaHandler } from './letter-work-calendar-formula.handler.js';
import { LetterFormulaRegistryRunner } from './letter-formula-registry.runner.js';
import {
  LetterFormulaNodeSourceHandler,
  LetterFormulaProjectSourceHandler,
  LetterFormulaTaskSourceHandler,
} from './letter-formula-source.handler.js';
import {
  LetterFormulaDeletedSourceHandler,
  LetterFormulaNodeDeletedSourceHandler,
  LetterFormulaTaskSystemRunner,
} from './letter-formula-system-source.handler.js';
import {
  LETTER_FORMULA_RECALC_PREFIX,
  LETTER_FORMULA_RECALC_QUEUE,
  type LetterFormulaRecalcJobData,
} from './letter-formula-recalc.queue.js';

/**
 * Фоновый воркер массового пересчёта формул писем (`concurrency: 1`):
 * разгружает однопоточный `EventDispatcher` и защищает пул БД от параллельных тяжёлых волн.
 */
@Injectable()
export class LetterFormulaRecalcWorker implements OnModuleInit, OnModuleDestroy {
  private connection?: Redis;
  private worker?: Worker<LetterFormulaRecalcJobData>;

  constructor(
    private readonly runner: LetterFormulaRegistryRunner,
    private readonly logger: PinoLogger,
    @Optional() private readonly definitionHandler?: LetterFormulaDefinitionHandler,
    @Optional() private readonly taskSource?: LetterFormulaTaskSourceHandler,
    @Optional() private readonly projectSource?: LetterFormulaProjectSourceHandler,
    @Optional() private readonly nodeSource?: LetterFormulaNodeSourceHandler,
    @Optional() private readonly taskSystemRunner?: LetterFormulaTaskSystemRunner,
    @Optional() private readonly deletedSource?: LetterFormulaDeletedSourceHandler,
    @Optional() private readonly nodeDeletedSource?: LetterFormulaNodeDeletedSourceHandler,
    @Optional() private readonly workCalendarHandler?: LetterWorkCalendarFormulaHandler,
  ) {
    this.logger.setContext(LetterFormulaRecalcWorker.name);
  }

  onModuleInit(): void {
    if (isWorkersDisabled()) return;
    const url = process.env.REDIS_URL;
    if (!url) return;
    this.connection = createRedisClient(
      url,
      'api:bull:letter-formula-recalc:worker',
      { maxRetriesPerRequest: null },
      { heartbeat: false },
    );
    this.worker = new Worker<LetterFormulaRecalcJobData>(
      LETTER_FORMULA_RECALC_QUEUE,
      async (job) => {
        const { event } = job.data;
        switch (event.type) {
          case CUSTOM_FIELD_EVENTS.DEFINITION_CHANGED:
            await this.definitionHandler?.processEvent(event);
            return;
          case CALENDAR_EVENTS.WORK_CALENDAR_CHANGED:
            await this.workCalendarHandler?.processEvent(event);
            return;
          case TASK_EVENTS.UPDATED:
            await this.taskSource?.processEvent(event);
            return;
          case PROJECT_EVENTS.UPDATED:
            await this.projectSource?.processEvent(event);
            return;
          case PROJECT_EVENTS.NODE_UPDATED:
            await this.nodeSource?.processEvent(event);
            return;
          case TASK_EVENTS.STAGE_CHANGED:
          case TASK_EVENTS.ASSIGNED:
            await this.taskSystemRunner?.processEvent(event);
            return;
          case TASK_EVENTS.DELETED:
            await this.deletedSource?.processEvent(event);
            return;
          case PROJECT_EVENTS.NODE_DELETED:
            await this.nodeDeletedSource?.processEvent(event);
            return;
          default:
            await this.runner.processQueuedEvent(event);
        }
      },
      { connection: this.connection, prefix: LETTER_FORMULA_RECALC_PREFIX, concurrency: 1 },
    );
    this.worker.on('failed', (job, error) => {
      this.logger.warn(
        { jobId: job?.id, err: error },
        'Фоновый пересчёт формул писем завершился с ошибкой',
      );
    });
    this.worker.on('error', (error) => {
      this.logger.warn({ err: error }, 'Ошибка воркера пересчёта формул писем');
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    this.connection?.disconnect();
  }
}
