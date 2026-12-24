import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Queue, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { isWorkersDisabled } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../../core/redis/redis-connection.js';
import { ProjectNodesRepository } from '../project-nodes.repository.js';
import { FolderIndicatorRecalcService } from './folder-indicator-recalc.service.js';

/** Имя BullMQ-очереди массового фонового пересчёта показателей типа папки (#865). */
export const FOLDER_INDICATORS_RECALC_QUEUE = 'folder-indicators-recalc';

interface KindRecalcJobData {
  kindId: string;
  actorId: string | null;
}

const CHUNK_SIZE = 20;

/**
 * Фоновый пересчёт показателей всех папок типа (#865, ADR-0042):
 * запускается при правке списка показателей у `NodeKind` или публикации
 * маршрута задач (`resultIssued`). Работает чанками по 20 папок по keyset `id`.
 * Обязательно соблюдает `isWorkersDisabled()` (#1264) и `{ heartbeat: false }` (#507).
 */
@Injectable()
export class FolderIndicatorsRecalcWorker implements OnModuleInit, OnModuleDestroy {
  private queue: Queue<KindRecalcJobData> | null = null;
  private worker: Worker<KindRecalcJobData> | null = null;
  private queueConnection: Redis | null = null;
  private workerConnection: Redis | null = null;

  constructor(
    private readonly nodes: ProjectNodesRepository,
    private readonly txRunner: TransactionRunner,
    private readonly recalc: FolderIndicatorRecalcService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(FolderIndicatorsRecalcWorker.name);
  }

  onModuleInit(): void {
    if (isWorkersDisabled()) return;
    const url = process.env.REDIS_URL;
    if (!url) return;

    this.queueConnection = createRedisClient(
      url,
      'api:bull:folder-indicators:queue',
      { maxRetriesPerRequest: null },
      { heartbeat: false },
    );
    this.queue = new Queue<KindRecalcJobData>(FOLDER_INDICATORS_RECALC_QUEUE, {
      connection: this.queueConnection,
      prefix: process.env.BULLMQ_PREFIX ?? 'nodus',
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 1_000 },
        removeOnComplete: true,
        removeOnFail: 50,
      },
    });
    if (typeof this.queue.on === 'function') {
      this.queue.on('error', (error) => {
        this.logger.warn({ err: error }, 'Ошибка очереди пересчёта показателей типа папки');
      });
    }

    this.workerConnection = createRedisClient(
      url,
      'api:bull:folder-indicators:worker',
      { maxRetriesPerRequest: null },
      { heartbeat: false },
    );
    this.worker = new Worker<KindRecalcJobData>(
      FOLDER_INDICATORS_RECALC_QUEUE,
      (job) => this.processJob(job),
      {
        connection: this.workerConnection,
        prefix: process.env.BULLMQ_PREFIX ?? 'nodus',
        concurrency: 2,
      },
    );
    this.worker.on('failed', (job, error) => {
      this.logger.warn(
        { jobId: job?.id, kindId: job?.data?.kindId, error: error.message },
        'Ошибка фонового пересчёта показателей типа папки',
      );
    });
    if (typeof this.worker.on === 'function') {
      this.worker.on('error', (error) => {
        this.logger.warn({ err: error }, 'Ошибка воркера пересчёта показателей типа папки');
      });
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    await this.queue?.close();
    this.workerConnection?.disconnect();
    this.queueConnection?.disconnect();
  }

  /** Поставить фоновый пересчёт всех папок вида (если воркеры выключены — выполняется inline). */
  async enqueueKindRecalc(kindId: string, actorId: string | null): Promise<void> {
    if (!this.queue) {
      await this.recalcAllForKind(kindId, actorId);
      return;
    }
    await this.queue.add(
      'recalc-kind',
      { kindId, actorId },
      {
        deduplication: { id: `kind-${kindId}`, ttl: 2_000, extend: true, replace: true },
        delay: 500,
      },
    );
  }

  private async processJob(job: Job<KindRecalcJobData>): Promise<void> {
    await this.recalcAllForKind(job.data.kindId, job.data.actorId);
  }

  /** Keyset-обход всех папок вида чанками по 20 шт. в детерминированном порядке `projectId ASC`. */
  async recalcAllForKind(kindId: string, actorId: string | null): Promise<void> {
    const stageData =
      typeof this.recalc.prefetchStageData === 'function'
        ? await this.recalc.prefetchStageData()
        : undefined;
    let afterId: string | null = null;
    for (;;) {
      const page = await this.nodes.listByKindPage(kindId, afterId, CHUNK_SIZE);
      if (page.length === 0) break;
      const byProject = new Map<string, string[]>();
      for (const row of page) {
        const list = byProject.get(row.projectId) ?? [];
        list.push(row.id);
        byProject.set(row.projectId, list);
      }
      const sortedProjects = [...byProject.entries()].sort(([a], [b]) => a.localeCompare(b));
      for (const [projectId, nodeIds] of sortedProjects) {
        await this.txRunner.run((tx) =>
          this.recalc.recalcNodes(tx, projectId, nodeIds, actorId, stageData),
        );
      }
      if (page.length < CHUNK_SIZE) break;
      afterId = page[page.length - 1]!.id;
    }
  }
}
