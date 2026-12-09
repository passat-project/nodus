import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';
import { RULE_LIMITS } from '@nodus/contracts';

import { createRedisClient } from '../../../core/redis/redis-connection.js';

/** Очередь правил (#448): имя БЕЗ двоеточий (BullMQ, урок #150). */
export const WORKFLOW_RULES_QUEUE = 'workflow-rules';
export const WORKFLOW_RULES_PREFIX = 'nodus';

/** Задание события правил: ключ `маршрут × запись × событие` — дедуп
 *  повтора события; правила идут списком в порядке документа, воркер
 *  исполняет их последовательно (порядок правил на одно событие задан).
 *  `recordKind` — хозяин правила: задача, письмо или папка дерева проекта
 *  (`node_created`/`node_field_changed`, #448/#38). */
export interface RuleJobData {
  workflowId: string;
  /** id правил события — в порядке документа маршрута. */
  ruleIds: readonly string[];
  recordKind: 'task' | 'letter' | 'project' | 'node' | 'registry_row';
  recordId: string;
  eventId: string;
  /** «Запись события» (#463): задача, созданная из записи-хозяина, у правил
   *  «созданная задача получила итог / вернулась в работу». */
  eventRecord?: { kind: 'task'; id: string };
}

/** Ключ задания: повтор события (at-least-once outbox) не даёт второго
 *  запуска — одно задание на событие × запись. Двоеточий в ключе нет
 *  (BullMQ запрещает ':' в custom jobId, урок #150): id маршрута и записи —
 *  uuid. */
export function ruleJobId(data: RuleJobData): string {
  return `${data.workflowId}__${data.recordId}__${data.eventId}`;
}

/** Коды сетевых/инфраструктурных ошибок Redis, при которых outbox ждёт восстановления. */
const TRANSIENT_REDIS_CODES: ReadonlySet<string> = new Set([
  'ECONNREFUSED',
  'ETIMEDOUT',
  'ECONNRESET',
  'ENOTFOUND',
  'EPIPE',
  'EHOSTUNREACH',
  'ENETUNREACH',
]);

/** Фрагменты сообщений/имён транзиентных ошибок Redis и ioredis. */
const TRANSIENT_REDIS_PATTERNS: readonly string[] = [
  'MaxRetriesPerRequestError',
  'enableOfflineQueue',
  'Connection is closed',
  "Stream isn't writeable",
  'Command timed out',
  'LOADING',
  'READONLY',
  'CLUSTERDOWN',
  'BUSY',
];

/**
 * Определяет, вызвана ли ошибка `addBulk` временной недоступностью Redis (#1108).
 * Возвращает `true`, если соединение не в состоянии `ready` либо ошибка несёт
 * сетевой/инфраструктурный код или сообщение Redis/ioredis. Программные и
 * валидационные ошибки (например `Custom Id cannot contain :`, `TypeError`,
 * `WRONGTYPE`) при `status === 'ready'` возвращают `false`, чтобы в outbox
 * сработал стандартный poison-потолок.
 */
export function isTransientRedisError(error: unknown, status?: string): boolean {
  if (status !== undefined && status !== 'ready') return true;
  if (error === null || typeof error !== 'object') return false;
  const candidate = error as { code?: unknown; name?: unknown; message?: unknown };
  if (typeof candidate.code === 'string' && TRANSIENT_REDIS_CODES.has(candidate.code)) {
    return true;
  }
  if (candidate.name === 'MaxRetriesPerRequestError') return true;
  if (typeof candidate.message === 'string') {
    for (const code of TRANSIENT_REDIS_CODES) {
      if (candidate.message.includes(code)) return true;
    }
    for (const pattern of TRANSIENT_REDIS_PATTERNS) {
      if (candidate.message.includes(pattern)) return true;
    }
  }
  return false;
}

/**
 * Продюсер очереди правил (#448): обработчик outbox ставит ОДНО задание на
 * событие × запись со списком подошедших правил. Массовые события — порциями
 * по `RULE_LIMITS.batch` (`addBulk`): одно событие может задеть много записей.
 * Подключение — своё (`enableOfflineQueue: false`, `maxRetriesPerRequest: 1`):
 * при падении Redis `addBulk` быстро отклоняется и не подвешивает `EventDispatcher`;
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
    // Продюсер не держит команды в offline-очереди (gotcha backend.md): при
    // разрыве Redis `addBulk` быстро отклоняется, и outbox повторяет событие.
    this.connection = createRedisClient(url, 'api:bull:workflow-rules', {
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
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
              // DATA-12: 3 попытки с экспоненциальным бэкоффом на транзиентные сбои
              // БД/deadlock; повтор уже выполненного правила идемпотентно режется findRun.
              attempts: 3,
              backoff: { type: 'exponential', delay: 2_000 },
              removeOnComplete: 100,
              removeOnFail: 500,
            },
          })),
        );
      } catch (error) {
        if (!isTransientRedisError(error, this.connection?.status)) {
          throw error;
        }
        // DATA-12/#1108: временная недоступность Redis — не «яд» для outbox:
        // помечаем ошибку retryForever, чтобы EventDispatcher не снял событие
        // после потолка попыток и задание не потерялось без следа.
        this.logger.warn(
          { count: chunk.length, err: error },
          'Постановка заданий правил не удалась — outbox повторит после восстановления Redis',
        );
        throw Object.assign(
          new Error('Очередь правил недоступна — событие ждёт восстановления Redis', {
            cause: error,
          }),
          { retryForever: true },
        );
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue?.close();
    this.connection?.disconnect();
  }
}
