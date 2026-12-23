import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { ProcessCategory } from '@nodus/contracts';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { isWorkersDisabled } from '../../../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../../../core/redis/redis-connection.js';
import { isTransientRedisError } from '../../rules/workflow-rules.queue.js';
import { WorkflowEntityRegistry } from '../engine/entity-adapter.registry.js';
import { WorkflowRepository } from '../workflow.repository.js';

export const WORKFLOW_SYNC_QUEUE = 'workflows-sync';
const PREFIX = 'nodus';

export interface SyncJobData {
  workflowId: string;
  version: number;
  /** Категория сущностей маршрута: по ней выбирается адаптер владельца. */
  category: ProcessCategory;
  moves: { fromStageId: string; toStageId: string }[];
  restates: { stageId: string; systemState: string }[];
}

/**
 * Фоновый перенос сущностей публикации маршрута (#378, ADR-0021; «Процессы» —
 * ADR-0024): BullMQ-задание `workflows-sync` с jobId `<workflowId>__v<version>`.
 * Продюсер fail-fast (`enableOfflineQueue: false`, `maxRetriesPerRequest: 1`) с
 * `retryForever: true` на временный обрыв Redis; воркер держит своё соединение.
 */
@Injectable()
export class WorkflowSyncJob implements OnModuleInit, OnModuleDestroy {
  private connection?: Redis;
  private queue?: Queue<SyncJobData>;
  private workerConnection?: Redis;
  private worker?: Worker<SyncJobData>;

  constructor(
    private readonly workflows: WorkflowRepository,
    private readonly adapters: WorkflowEntityRegistry,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(WorkflowSyncJob.name);
  }

  async onModuleInit(): Promise<void> {
    if (isWorkersDisabled()) return;
    const url = process.env.REDIS_URL;
    if (!url) throw new Error('REDIS_URL не задан');
    try {
      this.connection = createRedisClient(url, 'api:bull:workflow-sync', {
        enableOfflineQueue: false,
        maxRetriesPerRequest: 1,
      });
      this.queue = new Queue<SyncJobData>(WORKFLOW_SYNC_QUEUE, {
        connection: this.connection,
        prefix: PREFIX,
      });
      this.queue.on('error', (error) => {
        this.logger.warn({ err: error }, 'Ошибка очереди переноса сущностей маршрута');
      });
      this.workerConnection = createRedisClient(
        url,
        'api:bull:workflow-sync:worker',
        { maxRetriesPerRequest: null, enableOfflineQueue: true },
        { heartbeat: false },
      );
      this.worker = new Worker<SyncJobData>(
        WORKFLOW_SYNC_QUEUE,
        async (job) => void (await this.run(job.data)),
        {
          connection: this.workerConnection,
          prefix: PREFIX,
          concurrency: 1,
        },
      );
      this.worker.on('failed', (job, error) =>
        this.logger.warn(
          { err: error, attempt: job?.attemptsMade, jobId: job?.id },
          'Перенос сущностей маршрута упал (повтор с backoff)',
        ),
      );
      this.worker.on('error', (error) => {
        this.logger.warn({ err: error }, 'Ошибка воркера переноса сущностей маршрута');
      });
    } catch (error) {
      await this.onModuleDestroy();
      throw error;
    }
  }

  /** Постановка задания (вызывает outbox-обработчик; jobId — дедуп версии). */
  async schedule(data: SyncJobData): Promise<void> {
    if (data.moves.length === 0 && data.restates.length === 0) return;
    if (!this.queue) {
      if (isWorkersDisabled()) return;
      throw Object.assign(
        new Error('Очередь переноса маршрута не инициализирована — ждём восстановления'),
        { retryForever: true },
      );
    }
    try {
      await this.queue.add('sync', data, {
        jobId: `${data.workflowId}__v${data.version}`,
        attempts: 8,
        backoff: { type: 'exponential', delay: 5_000 },
        removeOnComplete: 20,
        removeOnFail: 100,
      });
    } catch (error) {
      if (!isTransientRedisError(error, this.connection?.status)) throw error;
      this.logger.warn(
        { workflowId: data.workflowId, version: data.version, err: error },
        'Очередь переноса недоступна — outbox повторит после восстановления Redis',
      );
      throw Object.assign(
        new Error('Очередь переноса маршрута недоступна — ждём восстановления Redis', {
          cause: error,
        }),
        { retryForever: true },
      );
    }
  }

  /** Один прогон (public для тестов): число тронутых сущностей.
   *  Защищён от out-of-order ретраев: для архивных целей идёт по цепочке
   *  `migratedToStageId` до первой живой стадии, а для `restate` сверяет
   *  актуальный `systemState` стадии в БД. */
  async run(data: SyncJobData): Promise<number> {
    const adapter = this.adapters.get(data.category);
    let touched = 0;
    for (const move of data.moves) {
      const target = await this.resolveLiveTargetStage(move.toStageId);
      if (!target) {
        this.logger.warn(
          { workflowId: data.workflowId, fromStageId: move.fromStageId, toStageId: move.toStageId },
          'workflows: пропуск переноса — целевая стадия архивирована без живой замены',
        );
        continue;
      }
      if (target.id === move.fromStageId) continue;
      touched += await adapter.migrateStage(move.fromStageId, target);
    }
    for (const restate of data.restates) {
      const liveStage = await this.workflows.findStageById(restate.stageId);
      if (!liveStage || liveStage.archivedAt !== null) continue;
      touched += await adapter.restateStage(liveStage.id, liveStage.systemState);
    }
    if (touched > 0) {
      this.logger.info(
        { workflowId: data.workflowId, version: data.version, touched },
        'workflows: перенос сущностей публикации выполнен',
      );
    }
    return touched;
  }

  /** Проходит по цепочке `migratedToStageId` до первой живой (неархивной) стадии. */
  private async resolveLiveTargetStage(stageId: string) {
    const visited = new Set<string>();
    let currentId: string | null = stageId;
    while (currentId && !visited.has(currentId) && visited.size < 20) {
      visited.add(currentId);
      const stage = await this.workflows.findStageById(currentId);
      if (!stage) return null;
      if (stage.archivedAt === null) return stage;
      currentId = stage.migratedToStageId ?? null;
    }
    return null;
  }

  async onModuleDestroy(): Promise<void> {
    const worker = this.worker;
    const workerConn = this.workerConnection;
    const queue = this.queue;
    const conn = this.connection;
    this.worker = undefined;
    this.workerConnection = undefined;
    this.queue = undefined;
    this.connection = undefined;
    try {
      await Promise.allSettled([worker?.close(), queue?.close()]);
    } finally {
      workerConn?.disconnect();
      conn?.disconnect();
    }
  }
}
