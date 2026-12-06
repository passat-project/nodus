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
import { isWorkersDisabled } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../../core/redis/redis-connection.js';
import type { ConditionHost } from '../../custom-fields/ports/condition-records.port.js';
import { WORKFLOW_ENGINE, type WorkflowEnginePort } from '../ports/workflow-engine.port.js';
import { ConditionEvaluator } from '../workflow/conditions/evaluator.service.js';
import { StepRunner, type StepReportEntry } from '../workflow/steps/step-runner.service.js';
import {
  WORKFLOW_RULES_PREFIX,
  WORKFLOW_RULES_QUEUE,
  type RuleJobData,
} from './workflow-rules.queue.js';
import { RuleRunDuplicateError, WorkflowRulesRepository } from './workflow-rules.repository.js';

/** Системный актор правила без владельца: прав нет, авторство — система
 *  (канон системных действий модуля, `project-values.writer`). */
const SYSTEM_ACTOR: WorkflowActor = { id: '00000000-0000-0000-0000-000000000000', permissions: [] };

/** Итог запуска одного правила задания события: журнал пишется на правило,
 *  поэтому и ответ — по правилам (тесты и разбор сбоя). */
export interface RuleRunOutcome {
  ruleId: string;
  status: WorkflowRuleRunStatus | 'duplicate';
}

/**
 * Исполнитель правил (#448, ADR-0037 п.7): правило срабатывает после события
 * записи, отдельно от действия человека — в СВОЕЙ транзакции, от имени
 * владельца правила (нет владельца — системный актор). Задание несёт правила
 * события списком в порядке документа: воркер исполняет их последовательно,
 * сбой одного не останавливает следующие (у каждого свой журнал и счёт сбоев).
 * Порядок одного правила: дедуп запуска по ключу `rule × запись × событие` →
 * правило включено → изменение не от автоматики (иначе пропуск) → цепочка
 * правил не длиннее `RULE_LIMITS.chain` → условия по порядку → шаги тем же
 * `StepRunner`, что у кнопок. Успех сбрасывает серию сбоев; ошибка шага
 * откатывает транзакцию шагов, пишет `failed` отдельной транзакцией и после
 * `RULE_LIMITS.failuresToDisable` сбоев подряд отключает правило событием
 * `workflow.rule_disabled` (уведомление владельцу — модуль уведомлений).
 *
 * Дедуп — до эффектов: гонку двух заданий одного события ловит уникальный
 * ключ запуска (`RuleRunDuplicateError`), транзакция шагов откатывается
 * целиком — второго запуска и счёта сбоя нет (unified-model §7 «Повтор не
 * плодит дубли»).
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
    @Inject(WORKFLOW_ENGINE) private readonly engine: Pick<WorkflowEnginePort, 'execute' | 'lock'>,
    private readonly events: EventBus,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(WorkflowRulesWorker.name);
  }

  onModuleInit(): void {
    // В обслуживающих CLI (`NODUS_WORKERS_DISABLED=1`) воркер не поднимаем (#1264).
    if (isWorkersDisabled()) return;
    const url = process.env.REDIS_URL;
    if (!url) throw new Error('REDIS_URL не задан');
    // Без heartbeat: соединение занято блокирующими командами BullMQ Worker (#507).
    this.connection = createRedisClient(
      url,
      'api:bull:workflow-rules:worker',
      { maxRetriesPerRequest: null },
      { heartbeat: false },
    );
    this.worker = new Worker<RuleJobData>(
      WORKFLOW_RULES_QUEUE,
      async (job) => {
        await this.run(job.data);
      },
      {
        connection: this.connection,
        prefix: WORKFLOW_RULES_PREFIX,
        // Правила меняют записи: параллельность ограничена, чтобы пачка
        // событий одного маршрута не выедала пул соединений БД. Порядок
        // правил внутри события держит само задание (список по документу).
        concurrency: 2,
      },
    );
    this.worker.on('failed', (job, error) => {
      this.logger.warn(
        { jobId: job?.id, ruleIds: job?.data.ruleIds, err: error },
        'Запуск правил события упал',
      );
    });
  }

  /** Правила события — по порядку документа, каждое в своей транзакции.
   *  Сбой одного правила не останавливает следующие: причина уже в журнале
   *  правила, а задание события не перезапускается (`attempts: 1`). */
  async run(data: RuleJobData): Promise<readonly RuleRunOutcome[]> {
    const rules = new Map(
      (await this.repo.publishedRules(data.workflowId)).map((rule) => [rule.id, rule]),
    );
    const payload = await this.repo.eventPayload(data.eventId);
    // Событие вычищено retention-ом — запускать нечего.
    if (payload === null) {
      return data.ruleIds.map((ruleId) => ({ ruleId, status: 'duplicate' }));
    }
    const outcomes: RuleRunOutcome[] = [];
    let transientFailure: unknown = null;
    for (const ruleId of data.ruleIds) {
      try {
        outcomes.push({
          ruleId,
          status: await this.runRule(data, ruleId, rules.get(ruleId), payload),
        });
      } catch (error) {
        // Сбой вне журнала (БД недоступна, deadlock): даём отработать соседям,
        // затем пробрасываем для retry BullMQ (выполненные правила пропустятся по findRun, DATA-12).
        this.logger.warn({ ruleId, recordId: data.recordId, err: error }, 'Запуск правила упал');
        outcomes.push({ ruleId, status: 'failed' });
        transientFailure ??= error;
      }
    }
    if (transientFailure) throw transientFailure;
    return outcomes;
  }

  /** Один запуск правила — public для unit-тестов (без Redis). */
  async runRule(
    data: RuleJobData,
    ruleId: string,
    rule: WorkflowRule | undefined,
    payload: Record<string, unknown>,
  ): Promise<WorkflowRuleRunStatus | 'duplicate'> {
    const { workflowId, recordKind, recordId, eventId } = data;
    // Повтор доставки/задания: запуск уже записан — второй раз не выполняем.
    if (await this.repo.findRun(ruleId, recordId, eventId)) return 'duplicate';
    const skip = await this.skipReason(workflowId, rule, payload);
    if (skip !== null) {
      return this.record({ data, ruleId, status: 'skipped', reason: skip, report: [] });
    }
    const enabled = rule!;
    const actor = enabled.ownerId ? { id: enabled.ownerId, permissions: [] } : SYSTEM_ACTOR;
    const strOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);
    const host: ConditionHost = {
      kind: recordKind,
      id: recordId,
      // Для `registry_row_deleted` строка уже удалена из БД — передаём снимок контекста из payload (#636).
      // Для `created`/`updated` снимок не подставляется, чтобы формулы читали живую строку с `values` и правами актора.
      ...(recordKind === 'registry_row' &&
      enabled.event.kind === 'registry_row_deleted' &&
      typeof payload.registryId === 'string'
        ? {
            snapshot: {
              typeId: payload.registryId,
              projectId: strOrNull(payload.projectId),
              nodeId: strOrNull(payload.nodeId),
              taskId: strOrNull(payload.taskId),
              letterId: strOrNull(payload.letterId),
              values: {},
            },
          }
        : {}),
    };
    // Цепочка правил (#448): изменение сделано предыдущим правилом — глубина
    // на единицу больше; шаг кнопки цепочку не растит (у кнопок свой каскад).
    const chain = eventChainOf(payload) + 1;
    try {
      const outcome = await this.txRunner.run(
        async (tx): Promise<WorkflowRuleRunStatus | 'duplicate'> => {
          // Запись — под замком ДО условий (#463): два одновременных события
          // одной записи («оба последних поручения закрылись») идут по
          // очереди — второе видит новый статус и пропускается условием, а не
          // падает на переходе, засчитывая сбой автоотключения.
          if (recordKind !== 'node' && recordKind !== 'registry_row') {
            await this.engine.lock(tx, recordId, recordKind);
          }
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
            chain,
            ...(data.eventRecord ? { eventRecord: data.eventRecord } : {}),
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
      // Строку запуска уже вставило другое задание: транзакция шагов
      // откатилась — ни эффектов, ни счёта сбоя, ни второй строки журнала.
      if (error instanceof RuleRunDuplicateError) return 'duplicate';
      return this.fail(data, ruleId, enabled, error);
    }
  }

  /** Почему правило не выполняется (null — выполнять): выключено в документе
   *  или автоотключением, изменение сделано автоматикой при
   *  `onAutomation: false`, цепочка правил длиннее `RULE_LIMITS.chain`. */
  private async skipReason(
    workflowId: string,
    rule: WorkflowRule | undefined,
    payload: Record<string, unknown>,
  ): Promise<WorkflowRuleRunReason | null> {
    if (!rule || rule.enabled === false) return { kind: 'disabled' };
    const state = await this.repo.stateOf(workflowId, rule.id);
    if (state?.disabledAt) return { kind: 'disabled' };
    if (!rule.onAutomation && payload['via'] !== undefined) return { kind: 'automation' };
    // Цепочка длиннее потолка: дальше правило не идёт — иначе правила
    // запускали бы друг друга без конца (unified-model §7).
    if (eventChainOf(payload) >= RULE_LIMITS.chain) return { kind: 'chain' };
    return null;
  }

  /** Запись «пропущено» отдельной транзакцией (шагов не было — откатывать
   *  нечего). Строку уже вставило другое задание — `duplicate`. */
  private async record(entry: {
    data: RuleJobData;
    ruleId: string;
    status: WorkflowRuleRunStatus;
    reason: WorkflowRuleRunReason | null;
    report: readonly StepReportEntry[];
  }): Promise<WorkflowRuleRunStatus | 'duplicate'> {
    const { data } = entry;
    try {
      await this.txRunner.run(async (tx) => {
        await this.repo.insertRun(tx, {
          workflowId: data.workflowId,
          ruleId: entry.ruleId,
          recordKind: data.recordKind,
          recordId: data.recordId,
          eventId: data.eventId,
          status: entry.status,
          reason: entry.reason,
          report: entry.report,
        });
      });
      return entry.status;
    } catch (error) {
      if (error instanceof RuleRunDuplicateError) return 'duplicate';
      throw error;
    }
  }

  /** Сбой правила: транзакция шагов уже откатилась. Журнал, счётчик серии и
   *  автоотключение с событием — одной транзакцией. Строку запуска успело
   *  вставить другое задание — `duplicate`, без счёта сбоя. */
  private async fail(
    data: RuleJobData,
    ruleId: string,
    rule: WorkflowRule,
    error: unknown,
  ): Promise<'failed' | 'duplicate'> {
    const reason = failureReasonOf(error);
    // Журнал получает нейтральную причину, полный текст ошибки — только сюда.
    this.logger.error(
      { ruleId, recordId: data.recordId, reason, err: error },
      'Правило не выполнилось',
    );
    try {
      await this.txRunner.run(async (tx) => {
        await this.repo.insertRun(tx, {
          workflowId: data.workflowId,
          ruleId,
          recordKind: data.recordKind,
          recordId: data.recordId,
          eventId: data.eventId,
          status: 'failed',
          reason,
          report: [],
        });
        const failures = await this.repo.incrementFailures(tx, data.workflowId, ruleId);
        if (failures < RULE_LIMITS.failuresToDisable) return;
        const at = new Date();
        await this.repo.disable(tx, data.workflowId, ruleId, at);
        await this.events.emit(
          tx,
          WORKFLOW_EVENTS.RULE_DISABLED,
          {
            workflowId: data.workflowId,
            ruleId,
            ruleName: rule.name,
            ownerId: rule.ownerId,
          },
          { actorId: null, aggregateType: 'workflow', aggregateId: data.workflowId },
        );
      });
      return 'failed';
    } catch (failure) {
      if (failure instanceof RuleRunDuplicateError) return 'duplicate';
      throw failure;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    this.connection?.disconnect();
  }
}

/** Причина отказа в журнале: отказ шага — его детали (номер шага и причина),
 *  отказ домена — наша формулировка (настройщику её можно показать), прочие
 *  ошибки — нейтральный текст: подробности исключения (SQL, пути, тексты
 *  драйверов) остаются только в логе воркера. */
export function failureReasonOf(error: unknown): WorkflowRuleRunReason {
  if (error instanceof DomainException) {
    if (error.code === ErrorCode.WORKFLOW_STEP_FAILED) {
      return { kind: 'step', details: error.details ?? {} };
    }
    return { kind: 'error', message: error.message.slice(0, 500) };
  }
  return { kind: 'error', message: 'internal error' };
}

/** Глубина цепочки правил события (#448): изменение сделано правилом —
 *  сколько правил подряд привело к нему (старое событие без `chain` — 1);
 *  изменение кнопкой цепочку не растит — у кнопок свой каскад. */
function eventChainOf(payload: Record<string, unknown>): number {
  const via = payload['via'];
  if (typeof via !== 'object' || via === null) return 0;
  const mark = via as { kind?: unknown; chain?: unknown };
  if (mark.kind !== 'rule') return 0;
  return typeof mark.chain === 'number' ? mark.chain : 1;
}
