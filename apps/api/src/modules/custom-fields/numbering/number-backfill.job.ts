import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';
import {
  CUSTOM_FIELD_EVENTS,
  type NumberContainerHit,
  type NumberHostKind,
} from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { withSavepoint } from '../../../core/database/savepoint.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { isWorkersDisabled, prepareJobIdForEnqueue } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../../core/redis/redis-connection.js';
import type { FieldDefinitionRow } from '../definitions/definition.mapper.js';
import type { NumberHostRecord, NumberHostRegistry } from '../ports/number-host.port.js';
import type { NumberSeriesStore } from '../../workflows/ports/number-series.port.js';
import { readerOf } from './numbering-api.helpers.js';

export const NUMBER_BACKFILL_QUEUE = 'custom-fields-number-backfill';
const PREFIX = 'nodus';

/** Размер одного транзакционного чанка массовой выдачи номеров (25–50 записей). */
export const BACKFILL_CHUNK_SIZE = 30;

/** Порог синхронной выдачи: выше него пачка уходит в фоновую BullMQ-очередь. */
export const BACKFILL_SYNC_LIMIT = 50;

/** Минимальный payload BullMQ-задачи массовой выдачи (без PII и замороженных прав):
 *  активность и актуальные права актёра перепроверяются в момент исполнения воркером. */
export interface NumberBackfillJobData {
  definitionId: string;
  actorId: string;
  confirmEmptyNumberParts: boolean;
  atIso: string;
}

/** Элемент чанка массовой выдачи номера. */
export interface BackfillChunkItem {
  host: NumberHostRecord;
  hits: NumberContainerHit[];
  empty: boolean;
}

/** Проверяет, является ли ошибка конфликтом уникальности Prisma (`P2002`). */
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002'
  );
}

/**
 * Выполняет массовую выдачу номеров короткими транзакционными чанками по `BACKFILL_CHUNK_SIZE`
 * записей через `runRetryable`. Внутри каждого чанка сначала детерминированно блокирует все
 * записи по `(host.kind, host.id)` и отфильтровывает уже заполненные, и только затем вызывает
 * `series.next` + `writeNumber` в исходном порядке — это исключает инверсию блокировок
 * «счётчик → запись» (AB-BA deadlock `40P01`) внутри чанка.
 */
export async function executeBackfillChunks(deps: {
  txRunner: {
    run<T>(fn: (tx: TransactionClient) => Promise<T>): Promise<T>;
    runRetryable?<T>(fn: (tx: TransactionClient) => Promise<T>): Promise<T>;
  };
  series: NumberSeriesStore;
  hosts: NumberHostRegistry;
  seriesId: string;
  definitionId: string;
  actorId: string;
  definitions: readonly FieldDefinitionRow[];
  companyValues: ReadonlyMap<number, unknown>;
  codes: ReadonlyMap<string, string>;
  items: readonly BackfillChunkItem[];
  at: Date;
}): Promise<number> {
  const runTx =
    typeof deps.txRunner.runRetryable === 'function'
      ? deps.txRunner.runRetryable.bind(deps.txRunner)
      : deps.txRunner.run.bind(deps.txRunner);
  let issued = 0;
  for (let offset = 0; offset < deps.items.length; offset += BACKFILL_CHUNK_SIZE) {
    const chunk = deps.items.slice(offset, offset + BACKFILL_CHUNK_SIZE);
    issued += await runTx(async (tx) => {
      // Фаза 1: детерминированная блокировка всех записей чанка ДО первого лока счётчика.
      const eligibleIds = new Set<string>();
      const lockOrder = [...chunk].sort(
        (a, b) => a.host.kind.localeCompare(b.host.kind) || a.host.id.localeCompare(b.host.id),
      );
      for (const item of lockOrder) {
        const key = `${item.host.kind}:${item.host.id}`;
        const stillEmpty = deps.hosts.lockAndCheckNumberEmpty
          ? await deps.hosts.lockAndCheckNumberEmpty(
              tx,
              item.host.kind as NumberHostKind,
              item.host.id,
              deps.definitionId,
            )
          : true;
        if (stillEmpty) eligibleIds.add(key);
      }
      // Фаза 2: выдача номеров в исходном хронологическом порядке `chunk`.
      let count = 0;
      for (let i = 0; i < chunk.length; i += 1) {
        const item = chunk[i]!;
        if (!eligibleIds.has(`${item.host.kind}:${item.host.id}`)) continue;
        try {
          await withSavepoint(tx, `bf_${i}`, async () => {
            const assigned = await deps.series.next(tx, deps.seriesId, {
              hits: item.hits,
              at: deps.at,
              field: readerOf(item.host, deps.definitions, deps.companyValues, deps.codes),
              host: {
                kind: item.host.kind,
                id: item.host.id,
                fieldId: deps.definitionId,
                actorId: deps.actorId,
                source: 'backfill',
              },
            });
            await deps.hosts.writeNumber(
              tx,
              item.host.kind,
              item.host.id,
              deps.definitionId,
              assigned.display,
            );
          });
          count += 1;
        } catch (error) {
          if (isUniqueViolation(error)) continue;
          throw error;
        }
      }
      return count;
    });
  }
  return issued;
}

/**
 * Фоновая BullMQ-очередь массовой выдачи номеров существующим записям (`backfill`):
 * - продюсер fail-fast (`enableOfflineQueue: false`, `maxRetriesPerRequest: 1`), чтобы HTTP
 *   не зависал при падении Redis;
 * - воркер держит собственное соединение без heartbeat;
 * - детерминированный `jobId` по `definitionId` исключает дубли при повторных кликах;
 * - по завершении эмитит `custom_field.definition_changed` для автообновления UI без F5.
 */
@Injectable()
export class NumberBackfillJob implements OnModuleInit, OnModuleDestroy {
  private connection?: Redis;
  private workerConnection?: Redis;
  private queue?: Queue<NumberBackfillJobData>;
  private worker?: Worker<NumberBackfillJobData>;

  constructor(
    private readonly moduleRef: ModuleRef,
    private readonly txRunner: TransactionRunner,
    private readonly events: EventBus,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(NumberBackfillJob.name);
  }

  onModuleInit(): void {
    if (isWorkersDisabled()) return;
    const url = process.env.REDIS_URL;
    if (!url) throw new Error('REDIS_URL не задан');
    try {
      this.connection = createRedisClient(url, 'api:bull:number-backfill', {
        enableOfflineQueue: false,
        maxRetriesPerRequest: 1,
      });
      this.queue = new Queue<NumberBackfillJobData>(NUMBER_BACKFILL_QUEUE, {
        connection: this.connection,
        prefix: PREFIX,
      });
      this.queue.on('error', (error) => {
        this.logger.warn({ err: error }, 'Ошибка очереди массовой выдачи номеров');
      });
      this.workerConnection = createRedisClient(
        url,
        'api:bull:number-backfill:worker',
        { maxRetriesPerRequest: null, enableOfflineQueue: true },
        { heartbeat: false },
      );
      this.worker = new Worker<NumberBackfillJobData>(
        NUMBER_BACKFILL_QUEUE,
        async (job) => this.run(job.data),
        {
          connection: this.workerConnection,
          prefix: PREFIX,
          concurrency: 1,
        },
      );
      this.worker.on('failed', (job, error) => {
        this.logger.warn(
          { err: error, attempt: job?.attemptsMade, jobId: job?.id },
          'Фоновая массовая выдача номеров упала',
        );
      });
      this.worker.on('error', (error) => {
        this.logger.warn({ err: error }, 'Ошибка воркера массовой выдачи номеров');
      });
    } catch (error) {
      void this.onModuleDestroy();
      throw error;
    }
  }

  /** Доступна ли BullMQ-очередь для постановки фоновой выдачи. */
  get isReady(): boolean {
    return this.queue !== undefined;
  }

  /** Ставит массовую выдачу номеров в фоновую BullMQ-очередь с дедупликацией по `definitionId`. */
  async enqueue(data: NumberBackfillJobData): Promise<void> {
    if (!this.queue) return;
    const jobId = `backfill__${data.definitionId}`;
    const outcome = await prepareJobIdForEnqueue(this.queue, jobId, { removeCompleted: true });
    if (outcome === 'active' || outcome === 'reused') return;
    await this.queue.add('backfill', data, {
      jobId,
      attempts: 5,
      backoff: { type: 'exponential', delay: 3_000 },
      removeOnComplete: 50,
      removeOnFail: 100,
    });
  }

  /** Выполняет фоновую задачу массовой выдачи чанками и уведомляет клиентов об обновлении счетов. */
  async run(data: NumberBackfillJobData): Promise<void> {
    // Динамический импорт разрывает циклический граф ESM (NumberingApiService → NumberBackfillJob).
    const { NumberingApiService } = await import('./numbering-api.service.js');
    const api = this.moduleRef.get(NumberingApiService, { strict: false });
    const issued = await api.runBackfillJob(this.txRunner, data);
    if (issued > 0) {
      await this.txRunner.run((tx) =>
        this.events.emit(
          tx,
          CUSTOM_FIELD_EVENTS.DEFINITION_CHANGED,
          { definitionId: data.definitionId, change: 'updated', fields: ['numbering'] },
          {
            actorId: data.actorId,
            aggregateType: 'field_definition',
            aggregateId: data.definitionId,
          },
        ),
      );
    }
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
