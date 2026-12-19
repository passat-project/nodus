import {
  Inject,
  Injectable,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';

import { isWorkersDisabled } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient, duplicateRedisClient } from '../../../core/redis/redis-connection.js';
import { PinoLogger } from 'nestjs-pino';
import { COUNTER_THRESHOLDS, TASK_EVENTS, workdayDeadlineCutoff } from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { audienceIds } from '../access/task-access.js';
import { filterSecretProjectAudience } from '../tasks/task-project-move.guard.js';
import { TasksRepository } from '../tasks/tasks.repository.js';

export const OVERDUE_QUEUE = 'task-overdue';
const PREFIX = 'nodus';
const BATCH = 200;
/** Размер одной короткой транзакции сканера (защита от 10-секундного таймаута и цикла откатов, #1676). */
const CHUNK_SIZE = 25;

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
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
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

  /** Один проход (public для тестов): раздельные короткие транзакции для просрочки и напоминаний (#1676). */
  async runOnce(now = new Date()): Promise<number> {
    const { endUtc: soonEnd } = workdayDeadlineCutoff(
      now,
      COUNTER_THRESHOLDS.TASK_DEADLINE_SOON_HOURS,
    );
    const overdueCount = await this.processOverdue(now);
    const soonCount = await this.processDeadlineSoon(now, soonEnd);
    return overdueCount + soonCount;
  }

  /** Выбирает и уведомляет просроченные задачи отдельными короткими транзакциями. */
  private async processOverdue(now: Date): Promise<number> {
    const due = await this.txRunner.run((tx) => this.tasks.findOverdueToNotify(tx, now, BATCH));
    let notified = 0;
    for (let i = 0; i < due.length; i += CHUNK_SIZE) {
      const chunk = due.slice(i, i + CHUNK_SIZE);
      notified += await this.txRunner.run(async (tx) => {
        let count = 0;
        for (const task of chunk) {
          await this.tasks.markOverdueNotified(tx, task.id, now);
          const rawAudience = audienceIds(task);
          const audience = this.projects
            ? await filterSecretProjectAudience(this.projects, task.projectId, rawAudience, tx)
            : rawAudience;
          await this.eventBus.emit(
            tx,
            TASK_EVENTS.OVERDUE,
            {
              taskId: task.id,
              number: task.number,
              audience,
              title: task.title,
              deadline: task.deadline!.toISOString(),
              creatorId: task.creatorId,
              assigneeId: task.assigneeId,
            },
            { actorId: null, aggregateType: 'task', aggregateId: task.id },
          );
          count += 1;
        }
        return count;
      });
    }
    return notified;
  }

  /** Выбирает и атомарно захватывает задачи в окне 1 рабочего дня отдельными короткими транзакциями (#1676). */
  private async processDeadlineSoon(now: Date, soonEnd: Date): Promise<number> {
    if (typeof this.tasks.findDeadlineSoonToNotify !== 'function') return 0;
    const soon = await this.txRunner.run((tx) =>
      this.tasks.findDeadlineSoonToNotify(tx, now, soonEnd, BATCH),
    );
    let notified = 0;
    for (let i = 0; i < soon.length; i += CHUNK_SIZE) {
      const chunk = soon.slice(i, i + CHUNK_SIZE);
      notified += await this.txRunner.run(async (tx) => {
        let count = 0;
        for (const task of chunk) {
          const claimed = await this.tasks.claimDeadlineSoonNotified(tx, task, now);
          if (!claimed) continue;
          const rawAudience = audienceIds(task);
          const audience = this.projects
            ? await filterSecretProjectAudience(this.projects, task.projectId, rawAudience, tx)
            : rawAudience;
          const coexecutorIds = task.participants
            .filter((p) => p.role === 'coexecutor')
            .map((p) => p.userId);
          await this.eventBus.emit(
            tx,
            TASK_EVENTS.DEADLINE_SOON,
            {
              taskId: task.id,
              number: task.number,
              audience,
              title: task.title,
              deadline: task.deadline!.toISOString(),
              creatorId: task.creatorId,
              assigneeId: task.assigneeId,
              coexecutorIds,
            },
            { actorId: null, aggregateType: 'task', aggregateId: task.id },
          );
          count += 1;
        }
        return count;
      });
    }
    return notified;
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    this.workerConnection?.disconnect();
    await this.queue.close();
    this.connection.disconnect();
  }
}
