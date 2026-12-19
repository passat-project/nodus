import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';

import { isWorkersDisabled } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient, duplicateRedisClient } from '../../../core/redis/redis-connection.js';
import { PinoLogger } from 'nestjs-pino';
import { COUNTER_THRESHOLDS, TASK_EVENTS, workdayDeadlineCutoff } from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { audienceIds } from '../access/task-access.js';
import { TasksRepository } from '../tasks/tasks.repository.js';

export const OVERDUE_QUEUE = 'task-overdue';
const PREFIX = 'nodus';
const BATCH = 200;

/**
 * Сканер сроков и просрочки (мини-спека #37, #1676): каждые 5 минут —
 * 1. живые задачи с дедлайном в прошлом, ещё не уведомлённые, получают
 *    ОДНОКРАТНОЕ `task.overdue` (уведомление ответственному и постановщику),
 *    метка `overdue_notified_at` сбрасывается сменой срока/ответственного;
 * 2. живые задачи в окне 1 рабочего дня (`now < deadline <= soonEnd`, Пн–Пт),
 *    ещё не предупреждённые, получают ОДНОКРАТНОЕ `task.deadline_soon`
 *    (исполнителю и соисполнителям — колокольчик и чат задачи, без Web Push
 *    на телефон).
 * BullMQ Job Scheduler, горячие пути — частичные индексы
 * `tasks_overdue_scan_idx` и `tasks_deadline_soon_scan_idx`.
 */
@Injectable()
export class OverdueScanner implements OnModuleInit, OnModuleDestroy {
  private readonly connection: Redis;
  private readonly queue: Queue<Record<string, never>>;
  private workerConnection?: Redis;
  private worker?: Worker<Record<string, never>>;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly tasks: TasksRepository,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(OverdueScanner.name);
    const url = process.env.REDIS_URL;
    if (!url) throw new Error('REDIS_URL не задан');
    this.connection = createRedisClient(url, 'api:bull:task-overdue', {
      maxRetriesPerRequest: null,
    });
    this.queue = new Queue(OVERDUE_QUEUE, { connection: this.connection, prefix: PREFIX });
  }

  async onModuleInit(): Promise<void> {
    if (isWorkersDisabled()) return;
    await this.queue.upsertJobScheduler(
      'overdue-scan',
      { every: 5 * 60_000 },
      { name: 'scan', data: {}, opts: { removeOnComplete: 10, removeOnFail: 50 } },
    );
    this.workerConnection = duplicateRedisClient(this.connection, 'api:bull:task-overdue:worker');
    this.worker = new Worker<Record<string, never>>(
      OVERDUE_QUEUE,
      async () => void (await this.runOnce()),
      {
        connection: this.workerConnection,
        prefix: PREFIX,
        concurrency: 1,
      },
    );
    this.worker.on('failed', (_job, error) =>
      this.logger.warn({ err: error }, 'Сканер просрочки упал (повтор по расписанию)'),
    );
    this.worker.on('error', (error) => {
      this.logger.warn({ err: error }, 'Ошибка воркера сканера просрочки');
    });
  }

  /** Один проход (public для тестов): число уведомлённых о просрочке и скором сроке задач. */
  async runOnce(now = new Date()): Promise<number> {
    const { endUtc: soonEnd } = workdayDeadlineCutoff(
      now,
      COUNTER_THRESHOLDS.TASK_DEADLINE_SOON_HOURS,
    );
    return this.txRunner.run(async (tx) => {
      const due = await this.tasks.findOverdueToNotify(tx, now, BATCH);
      for (const task of due) {
        await this.tasks.markOverdueNotified(tx, task.id, now);
        await this.eventBus.emit(
          tx,
          TASK_EVENTS.OVERDUE,
          {
            taskId: task.id,
            number: task.number,
            audience: audienceIds(task),
            title: task.title,
            deadline: task.deadline!.toISOString(),
            creatorId: task.creatorId,
            assigneeId: task.assigneeId,
          },
          { actorId: null, aggregateType: 'task', aggregateId: task.id },
        );
      }
      const soon =
        typeof this.tasks.findDeadlineSoonToNotify === 'function'
          ? await this.tasks.findDeadlineSoonToNotify(tx, now, soonEnd, BATCH)
          : [];
      for (const task of soon) {
        await this.tasks.markDeadlineSoonNotified(tx, task.id, now);
        const coexecutorIds = task.participants
          .filter((p) => p.role === 'coexecutor')
          .map((p) => p.userId);
        await this.eventBus.emit(
          tx,
          TASK_EVENTS.DEADLINE_SOON,
          {
            taskId: task.id,
            number: task.number,
            audience: audienceIds(task),
            title: task.title,
            deadline: task.deadline!.toISOString(),
            creatorId: task.creatorId,
            assigneeId: task.assigneeId,
            coexecutorIds,
          },
          { actorId: null, aggregateType: 'task', aggregateId: task.id },
        );
      }
      return due.length + soon.length;
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    this.workerConnection?.disconnect();
    await this.queue.close();
    this.connection.disconnect();
  }
}
