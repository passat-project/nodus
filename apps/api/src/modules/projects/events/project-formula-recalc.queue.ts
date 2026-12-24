import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';
import { PROJECT_EVENTS, REGISTRY_EVENTS, type DomainEvent } from '@nodus/contracts';

import { isWorkersDisabled } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../../core/redis/redis-connection.js';

/** Очередь фонового массового пересчёта формул проектов и папок (без двоеточий). */
export const PROJECT_FORMULA_RECALC_QUEUE = 'project-formula-recalc';
export const PROJECT_FORMULA_RECALC_PREFIX = 'nodus';

export interface ProjectFormulaRecalcJobData {
  event: DomainEvent<Record<string, unknown>>;
}

/** Ключ схлопывания для массовых однотипных событий, пересчитывающих целую группу зависимостей. */
function deduplicationIdOf(event: DomainEvent<Record<string, unknown>>): string | null {
  const payload = event.payload;
  if (event.type === REGISTRY_EVENTS.ROW_CREATED && typeof payload.registryId === 'string') {
    return `reg-created-${payload.registryId.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  }
  if (event.type === PROJECT_EVENTS.TYPE_CHANGED && typeof payload.typeId === 'string') {
    return `proj-type-${payload.typeId.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  }
  if (event.type === PROJECT_EVENTS.NODE_KIND_CHANGED && typeof payload.kindId === 'string') {
    return `node-kind-${payload.kindId.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  }
  return null;
}

/**
 * Продюсер очереди массового пересчёта формул проектов и папок:
 * выносит волны пересчёта при смене доступа реестров, типов задач или видимости
 * из `EventDispatcher` в BullMQ с `concurrency: 1`.
 */
@Injectable()
export class ProjectFormulaRecalcQueue implements OnModuleInit, OnModuleDestroy {
  private connection?: Redis;
  private queue?: Queue<ProjectFormulaRecalcJobData>;

  constructor(private readonly logger: PinoLogger) {
    this.logger.setContext(ProjectFormulaRecalcQueue.name);
  }

  onModuleInit(): void {
    if (isWorkersDisabled()) return;
    const url = process.env.REDIS_URL;
    if (!url) return;
    this.connection = createRedisClient(url, 'api:bull:project-formula-recalc', {
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
    });
    this.queue = new Queue<ProjectFormulaRecalcJobData>(PROJECT_FORMULA_RECALC_QUEUE, {
      connection: this.connection,
      prefix: PROJECT_FORMULA_RECALC_PREFIX,
    });
    if (typeof this.queue.on === 'function') {
      this.queue.on('error', (error) => {
        this.logger.warn({ err: error }, 'Ошибка очереди пересчёта формул проектов');
      });
    }
  }

  /** Инициализирована ли очередь (в unit-тестах и без Redis возвращает `false`). */
  isReady(): boolean {
    return this.queue !== undefined;
  }

  /** Ставит фоновый пересчёт формул проектов/папок в BullMQ с идемпотентным `jobId`. */
  async enqueue(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!this.queue) throw new Error('Очередь пересчёта формул проектов не инициализирована');
    const safeJobId = `proj_formula_${event.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
    const serializableEvent: DomainEvent<Record<string, unknown>> = {
      id: event.id,
      type: event.type,
      aggregateType: event.aggregateType,
      aggregateId: event.aggregateId,
      actorId: event.actorId,
      payload: event.payload,
      createdAt:
        (event.createdAt as unknown) instanceof Date
          ? (event.createdAt as unknown as Date).toISOString()
          : String(event.createdAt),
    };
    const dedupId = deduplicationIdOf(event);
    try {
      await this.queue.add(
        'recalc',
        { event: serializableEvent },
        {
          ...(dedupId
            ? {
                deduplication: { id: dedupId, ttl: 2_000, extend: true, replace: true },
                delay: 500,
              }
            : { jobId: safeJobId }),
          attempts: 3,
          backoff: { type: 'exponential', delay: 2_000 },
          removeOnComplete: 100,
          removeOnFail: 200,
        },
      );
    } catch (error) {
      this.logger.warn(
        { eventId: event.id, err: error },
        'Не удалось поставить пересчёт формул проектов в BullMQ',
      );
      throw Object.assign(
        new Error('Очередь пересчёта формул проектов недоступна', { cause: error }),
        { retryForever: true },
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue?.close();
    this.connection?.disconnect();
  }
}
