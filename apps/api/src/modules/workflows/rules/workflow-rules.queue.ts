import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';
import { RULE_LIMITS } from '@nodus/contracts';

import { createRedisClient } from '../../../core/redis/redis-connection.js';

/** Очередь правил (#448): имя БЕЗ двоеточий (BullMQ, урок #150). */
export const WORKFLOW_RULES_QUEUE = 'workflow-rules';
export const WORKFLOW_RULES_PREFIX = 'nodus';

/** Задание запуска правила: ключ `rule × запись × событие` — дедуп повтора. */
export interface RuleJobData {
  workflowId: string;
  ruleId: string;
  recordKind: 'task' | 'letter';
  recordId: string;
  eventId: string;
}

/** Ключ задания: повтор события (at-least-once outbox) не даёт второго
 *  запуска. Двоеточия заменяются — BullMQ запрещает ':' в custom jobId
 *  (урок #150; id правила задаёт редактор, а не сервер). */
export function ruleJobId(data: RuleJobData): string {
  const ruleId = data.ruleId.replaceAll(':', '_');
  return `${ruleId}__${data.recordId}__${data.eventId}`;
}

/**
 * Продюсер очереди правил (#448): обработчики outbox ставят задание на каждое
 * подошедшее правило. Массовые события — порциями по `RULE_LIMITS.batch`
 * (`addBulk`): одно событие может задеть много правил и записей.
 * Подключение — своё (maxRetriesPerRequest=null, паттерн ThumbnailQueue);
 * живёт с onModuleInit, чтобы unit-тесты не требовали Redis.
 */
@Injectable()
export class WorkflowRulesQueue implements OnModuleInit, OnModuleDestroy {
  private connection?: Redis;
  private queue?: Queue<RuleJobData>;

  constructor(private readonly logger: PinoLogger) {
    this.logger.setContext(WorkflowRulesQueue.name);
  }

  onModuleInit(): void {
    const url = process.env.REDIS_URL;
    if (!url) throw new Error('REDIS_URL не задан');
    this.connection = createRedisClient(url, 'api:bull:workflow-rules', {
      maxRetriesPerRequest: null,
    });
    this.queue = new Queue<RuleJobData>(WORKFLOW_RULES_QUEUE, {
      connection: this.connection,
      prefix: WORKFLOW_RULES_PREFIX,
    });
  }

  /** Постановка заданий порциями: jobId = ключ запуска (повтор — no-op). */
  async enqueue(jobs: readonly RuleJobData[]): Promise<void> {
    if (jobs.length === 0) return;
    const queue = this.queue;
    if (!queue) throw new Error('Очередь правил не инициализирована');
    for (let index = 0; index < jobs.length; index += RULE_LIMITS.batch) {
      const chunk = jobs.slice(index, index + RULE_LIMITS.batch);
      try {
        await queue.addBulk(
          chunk.map((data) => ({
            name: 'run',
            data,
            opts: {
              jobId: ruleJobId(data),
              // Один запуск: повтор — новая доставка события, а не retry
              // (сбой правила разбирает журнал, а не очередь).
              attempts: 1,
              removeOnComplete: 100,
              removeOnFail: 500,
            },
          })),
        );
      } catch (error) {
        // Недоступный Redis не валит обработчик события: следующее событие
        // поставит правило снова, журнал покажет «не сработало».
        this.logger.warn(
          { count: chunk.length, err: error },
          'Постановка заданий правил не удалась (не критично)',
        );
        return;
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue?.close();
    this.connection?.disconnect();
  }
}
