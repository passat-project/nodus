import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import {
  RULE_LIMITS,
  WORKFLOW_EVENTS,
  type WorkflowRule,
  type WorkflowRuleRunReason,
  type WorkflowRuleRunStatus,
} from '@nodus/contracts';

import type {
  TransactionClient,
  TransactionRunner,
} from '../../../core/database/transaction-runner.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import { createRedisClient } from '../../../core/redis/redis-connection.js';
import { isWorkersDisabled } from '../../../core/redis/bullmq-helpers.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { RegistryReader } from '../../registries/ports/registry-reader.port.js';
import {
  WORKFLOW_RULES_PREFIX,
  WORKFLOW_RULES_QUEUE,
  type RuleJobData,
} from './workflow-rules.queue.js';
import {
  RuleRunDuplicateError,
  type WorkflowRulesRepository,
} from './workflow-rules.repository.js';
import {
  failureReasonOf,
  safeDisabledOwnerId,
  type RuleOwnerHostDeps,
} from './workflow-rules.worker.helpers.js';

/** Создаёт Redis-подключение и BullMQ-воркер для очереди правил автоматизации. */
export function createRulesWorker(
  url: string,
  handler: (data: RuleJobData, opts: { isFinalAttempt: boolean }) => Promise<unknown>,
  logger: { warn(obj: Record<string, unknown>, msg: string): void },
): { connection: Redis; worker: Worker<RuleJobData> } | null {
  if (isWorkersDisabled()) return null;
  const connection = createRedisClient(
    url,
    'api:bull:workflow-rules:worker',
    { maxRetriesPerRequest: null },
    { heartbeat: false },
  );
  const worker = new Worker<RuleJobData>(
    WORKFLOW_RULES_QUEUE,
    async (job) => {
      await handler(job.data, { isFinalAttempt: job.attemptsMade + 1 >= (job.opts.attempts ?? 1) });
    },
    { connection, prefix: WORKFLOW_RULES_PREFIX, concurrency: 2 },
  );
  worker.on('failed', (job, err) =>
    logger.warn({ jobId: job?.id, ruleIds: job?.data.ruleIds, err }, 'Запуск правил события упал'),
  );
  worker.on('error', (err) => logger.warn({ err }, 'Ошибка воркера правил автоматизации'));
  return { connection, worker };
}

/** Фиксирует сбой правила в отдельной транзакции: журнал, серия сбоев и автоотключение. */
export async function recordRuleFailure(
  deps: {
    txRunner: Pick<TransactionRunner, 'run'>;
    repo: Pick<WorkflowRulesRepository, 'insertRun' | 'incrementFailures' | 'disable'>;
    events: Pick<EventBus, 'emit'>;
    logger: { error(obj: Record<string, unknown>, msg: string): void };
    hostDeps: RuleOwnerHostDeps;
  },
  data: RuleJobData,
  ruleId: string,
  rule: WorkflowRule,
  error: unknown,
  payload: Record<string, unknown>,
): Promise<'failed' | 'duplicate'> {
  const reason = failureReasonOf(error);
  deps.logger.error(
    { ruleId, recordId: data.recordId, reason, err: error },
    'Правило не выполнилось',
  );
  const notifyOwnerId = await safeDisabledOwnerId(
    data,
    rule.ownerId,
    payload,
    deps.hostDeps,
    rule.event.kind,
  );
  try {
    await deps.txRunner.run(async (tx: TransactionClient) => {
      await deps.repo.insertRun(tx, {
        workflowId: data.workflowId,
        ruleId,
        recordKind: data.recordKind,
        recordId: data.recordId,
        eventId: data.eventId,
        status: 'failed',
        reason,
        report: [],
      });
      const failures = await deps.repo.incrementFailures(tx, data.workflowId, ruleId);
      if (failures < RULE_LIMITS.failuresToDisable) return;
      await deps.repo.disable(tx, data.workflowId, ruleId, new Date());
      await deps.events.emit(
        tx,
        WORKFLOW_EVENTS.RULE_DISABLED,
        { workflowId: data.workflowId, ruleId, ruleName: rule.name, ownerId: notifyOwnerId },
        { actorId: null, aggregateType: 'workflow', aggregateId: data.workflowId },
      );
    });
    return 'failed';
  } catch (failure) {
    if (failure instanceof RuleRunDuplicateError) return 'duplicate';
    throw failure;
  }
}

/** Блокирует запись-хост правила ДО проверки условий (все 5 категорий записей). */
export async function lockRuleHost(
  tx: TransactionClient,
  data: Pick<RuleJobData, 'recordKind' | 'recordId'>,
  eventKind: WorkflowRule['event']['kind'],
  deps: {
    engine: {
      lock(tx: TransactionClient, id: string, kind: 'task' | 'letter' | 'project'): Promise<void>;
    };
    projects?: Pick<ProjectReader, 'lockNode'>;
    registries?: Pick<RegistryReader, 'lockRow'>;
  },
): Promise<void> {
  if (data.recordKind === 'node') {
    await deps.projects?.lockNode?.(tx, data.recordId);
    return;
  }
  if (data.recordKind === 'registry_row') {
    if (eventKind !== 'registry_row_deleted') await deps.registries?.lockRow?.(tx, data.recordId);
    return;
  }
  await deps.engine.lock(tx, data.recordId, data.recordKind);
}

/** Записывает результат пропуска/выполнения правила в отдельной транзакции. */
export async function recordRuleRun(
  txRunner: Pick<TransactionRunner, 'run'>,
  repo: Pick<WorkflowRulesRepository, 'insertRun'>,
  entry: {
    data: RuleJobData;
    ruleId: string;
    status: WorkflowRuleRunStatus;
    reason: WorkflowRuleRunReason | null;
    report: readonly {
      step: string;
      kind: string;
      skipped: boolean;
      records: { kind: string; id: string }[];
    }[];
  },
): Promise<WorkflowRuleRunStatus | 'duplicate'> {
  const { data, ruleId, status, reason, report } = entry;
  try {
    await txRunner.run((tx: TransactionClient) =>
      repo.insertRun(tx, {
        workflowId: data.workflowId,
        ruleId,
        recordKind: data.recordKind,
        recordId: data.recordId,
        eventId: data.eventId,
        status,
        reason,
        report,
      }),
    );
    return status;
  } catch (error) {
    if (error instanceof RuleRunDuplicateError) return 'duplicate';
    throw error;
  }
}
