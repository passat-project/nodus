import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';
import {
  ErrorCode,
  RULE_LIMITS,
  WORKFLOW_EVENTS,
  type WorkflowRule,
  type WorkflowRuleRunReason,
  type WorkflowRuleRunStatus,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import type { WorkflowActor } from '../../../core/ports/workflow-entity.port.js';
import { createRedisClient, duplicateRedisClient } from '../../../core/redis/redis-connection.js';
import type { ConditionHost } from '../../custom-fields/ports/condition-records.port.js';
import { WORKFLOW_ENGINE, type WorkflowEnginePort } from '../ports/workflow-engine.port.js';
import { ConditionEvaluator } from '../workflow/conditions/evaluator.service.js';
import { StepRunner, type StepReportEntry } from '../workflow/steps/step-runner.service.js';
import {
  WORKFLOW_RULES_PREFIX,
  WORKFLOW_RULES_QUEUE,
  type RuleJobData,
} from './workflow-rules.queue.js';
import { WorkflowRulesRepository } from './workflow-rules.repository.js';

/** Системный актор правила без владельца: прав нет, авторство — система
 *  (канон системных действий модуля, `project-values.writer`). */
const SYSTEM_ACTOR: WorkflowActor = { id: '00000000-0000-0000-0000-000000000000', permissions: [] };

/**
 * Исполнитель правил (#448, ADR-0037 п.7): правило срабатывает после события
 * записи, отдельно от действия человека — в СВОЕЙ транзакции, от имени
 * владельца правила (нет владельца — системный актор). Порядок: дедуп запуска
 * по ключу `rule × запись × событие` → правило включено → изменение не от
 * автоматики (иначе пропуск) → условия по порядку → шаги тем же `StepRunner`,
 * что у кнопок. Успех сбрасывает серию сбоев; ошибка шага откатывает
 * транзакцию шагов, пишет `failed` отдельной транзакцией и после
 * `RULE_LIMITS.failuresToDisable` сбоев подряд отключает правило событием
 * `workflow.rule_disabled` (уведомление владельцу — модуль уведомлений).
 *
 * Записи, которых смотрящий не видит, в причины отказа не попадают — журнал
 * называет только видимое (видимость одна, #635).
 */
@Injectable()
export class WorkflowRulesWorker implements OnModuleInit, OnModuleDestroy {
  private connection?: Redis;
  private worker?: Worker<RuleJobData>;

  constructor(
    private readonly repo: WorkflowRulesRepository,
    private readonly txRunner: TransactionRunner,
    private readonly conditions: ConditionEvaluator,
    private readonly steps: StepRunner,
    @Inject(WORKFLOW_ENGINE) private readonly engine: Pick<WorkflowEnginePort, 'execute'>,
    private readonly events: EventBus,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(WorkflowRulesWorker.name);
  }

  onModuleInit(): void {
    const url = process.env.REDIS_URL;
    if (!url) throw new Error('REDIS_URL не задан');
    this.connection = createRedisClient(url, 'api:bull:workflow-rules:worker', {
      maxRetriesPerRequest: null,
    });
    this.worker = new Worker<RuleJobData>(
      WORKFLOW_RULES_QUEUE,
      async (job) => {
        await this.run(job.data);
      },
      {
        connection: duplicateRedisClient(this.connection, 'api:bull:workflow-rules:worker:conn'),
        prefix: WORKFLOW_RULES_PREFIX,
        // Правила меняют записи: параллельность ограничена, чтобы пачка
        // событий одного маршрута не выедала пул соединений БД.
        concurrency: 2,
      },
    );
    this.worker.on('failed', (job, error) => {
      this.logger.warn(
        { jobId: job?.id, ruleId: job?.data.ruleId, err: error },
        'Запуск правила упал',
      );
    });
  }

  /** Один запуск правила — public для unit-тестов (без Redis). */
  async run(data: RuleJobData): Promise<WorkflowRuleRunStatus | 'duplicate'> {
    const { workflowId, ruleId, recordKind, recordId, eventId } = data;
    // Повтор доставки/задания: запуск уже записан — второй раз не выполняем.
    if (await this.repo.findRun(ruleId, recordId, eventId)) return 'duplicate';
    const payload = await this.repo.eventPayload(eventId);
    if (payload === null) return 'duplicate'; // событие вычищено — запускать нечего
    const rule = (await this.repo.publishedRules(workflowId)).find((item) => item.id === ruleId);
    const skip = await this.skipReason(workflowId, rule, payload);
    if (skip !== null) {
      await this.record({ data, status: 'skipped', reason: skip, report: [] });
      return 'skipped';
    }
    const enabled = rule!;
    const actor = enabled.ownerId ? { id: enabled.ownerId, permissions: [] } : SYSTEM_ACTOR;
    const host: ConditionHost = { kind: recordKind, id: recordId };
    try {
      const outcome = await this.txRunner.run(
        async (tx): Promise<WorkflowRuleRunStatus | 'duplicate'> => {
          if (await this.repo.findRun(ruleId, recordId, eventId, tx)) return 'duplicate';
          const runtime = await this.conditions.runtime(tx, host, actor);
          for (const [index, condition] of enabled.conditions.entries()) {
            if (await runtime.conditionPasses(condition)) continue;
            await this.repo.insertRun(tx, {
              workflowId,
              ruleId,
              recordKind,
              recordId,
              eventId,
              status: 'skipped',
              reason: { kind: 'condition', index },
              report: [],
            });
            return 'skipped';
          }
          const report = await this.steps.run(tx, enabled.steps, {
            host,
            actor,
            owner: { kind: 'rule', id: enabled.id, name: enabled.name },
            depth: 0,
            transition: async (innerTx, record, choice, opts) => {
              await this.engine.execute(innerTx, record.id, record.kind, actor, choice, {
                ...(opts.form ? { form: opts.form } : {}),
                automation: { depth: opts.depth, runSteps: opts.runSteps },
              });
            },
          });
          await this.repo.insertRun(tx, {
            workflowId,
            ruleId,
            recordKind,
            recordId,
            eventId,
            status: 'done',
            reason: null,
            report,
          });
          // Серия сбоев подряд сброшена: следующая ошибка начнёт счёт заново.
          await this.repo.resetState(tx, workflowId, ruleId);
          return 'done';
        },
      );
      return outcome;
    } catch (error) {
      await this.fail(data, enabled, error);
      return 'failed';
    }
  }

  /** Почему правило не выполняется (null — выполнять): выключено в документе
   *  или автоотключением, изменение сделано автоматикой при
   *  `onAutomation: false`. */
  private async skipReason(
    workflowId: string,
    rule: WorkflowRule | undefined,
    payload: Record<string, unknown>,
  ): Promise<WorkflowRuleRunReason | null> {
    if (!rule || rule.enabled === false) return { kind: 'disabled' };
    const state = await this.repo.stateOf(workflowId, rule.id);
    if (state?.disabledAt) return { kind: 'disabled' };
    if (!rule.onAutomation && payload['via'] !== undefined) return { kind: 'automation' };
    return null;
  }

  /** Запись «пропущено» отдельной транзакцией (шагов не было — откатывать
   *  нечего). */
  private async record(entry: {
    data: RuleJobData;
    status: WorkflowRuleRunStatus;
    reason: WorkflowRuleRunReason | null;
    report: readonly StepReportEntry[];
  }): Promise<void> {
    const { data } = entry;
    await this.txRunner.run(async (tx) => {
      await this.repo.insertRun(tx, {
        workflowId: data.workflowId,
        ruleId: data.ruleId,
        recordKind: data.recordKind,
        recordId: data.recordId,
        eventId: data.eventId,
        status: entry.status,
        reason: entry.reason,
        report: entry.report,
      });
    });
  }

  /** Сбой правила: транзакция шагов уже откатилась. Журнал, счётчик серии и
   *  автоотключение с событием — одной транзакцией. */
  private async fail(data: RuleJobData, rule: WorkflowRule, error: unknown): Promise<void> {
    const reason = failureReasonOf(error);
    this.logger.warn(
      { ruleId: rule.id, recordId: data.recordId, reason, err: error },
      'Правило не выполнилось',
    );
    await this.txRunner.run(async (tx) => {
      await this.repo.insertRun(tx, {
        workflowId: data.workflowId,
        ruleId: rule.id,
        recordKind: data.recordKind,
        recordId: data.recordId,
        eventId: data.eventId,
        status: 'failed',
        reason,
        report: [],
      });
      const failures = await this.repo.incrementFailures(tx, data.workflowId, rule.id);
      if (failures < RULE_LIMITS.failuresToDisable) return;
      const at = new Date();
      await this.repo.disable(tx, data.workflowId, rule.id, at);
      await this.events.emit(
        tx,
        WORKFLOW_EVENTS.RULE_DISABLED,
        {
          workflowId: data.workflowId,
          ruleId: rule.id,
          ruleName: rule.name,
          ownerId: rule.ownerId,
        },
        { actorId: null, aggregateType: 'workflow', aggregateId: data.workflowId },
      );
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    this.connection?.disconnect();
  }
}

/** Причина отказа в журнале: отказ шага — его детали (номер шага и причина),
 *  прочее — сообщение ошибки. */
export function failureReasonOf(error: unknown): WorkflowRuleRunReason {
  if (error instanceof DomainException && error.code === ErrorCode.WORKFLOW_STEP_FAILED) {
    return { kind: 'step', details: error.details ?? {} };
  }
  const message = error instanceof Error ? error.message : String(error);
  return { kind: 'error', message: message.slice(0, 500) };
}
