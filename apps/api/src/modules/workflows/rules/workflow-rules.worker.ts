import {
  forwardRef,
  Inject,
  Injectable,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';
import {
  RULE_LIMITS,
  type WorkflowRule,
  type WorkflowRuleRunReason,
  type WorkflowRuleRunStatus,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../../core/ports/role-membership.port.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import type { WorkflowActor } from '../../../core/ports/workflow-entity.port.js';
import { isWorkersDisabled } from '../../../core/redis/bullmq-helpers.js';
import {
  LETTER_REF_READER,
  type LetterRefReader,
} from '../../correspondence/ports/letter-ref-reader.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  REGISTRY_READER,
  type RegistryReader,
} from '../../registries/ports/registry-reader.port.js';
import { TASK_REF_READER, type TaskRefReader } from '../../tasks/ports/task-ref-reader.port.js';
import { WORKFLOW_ENGINE, type WorkflowEnginePort } from '../ports/workflow-engine.port.js';
import { ConditionEvaluator } from '../workflow/conditions/evaluator.service.js';
import { StepRunner, type StepReportEntry } from '../workflow/steps/step-runner.service.js';
import type { RuleJobData } from './workflow-rules.queue.js';
import { RuleRunDuplicateError, WorkflowRulesRepository } from './workflow-rules.repository.js';
import {
  canOwnerRunOnProjectHost,
  conditionHostOf,
  createRulesWorker,
  eventChainOf,
  isTransientRuleError,
  lockRuleHost,
  recordRuleFailure,
  recordRuleRun,
} from './workflow-rules.worker.helpers.js';

export { failureReasonOf } from './workflow-rules.worker.helpers.js';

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
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
    @Optional() @Inject(ROLE_MEMBERSHIP_READER) private readonly roles?: RoleMembershipReader,
    @Optional() @Inject(USER_PROFILE_READER) private readonly profiles?: UserProfileReader,
    @Optional() @Inject(TASK_REF_READER) private readonly tasks?: TaskRefReader,
    @Optional() @Inject(LETTER_REF_READER) private readonly letters?: LetterRefReader,
    @Optional()
    @Inject(forwardRef(() => REGISTRY_READER))
    private readonly registries?: RegistryReader,
  ) {
    this.logger.setContext(WorkflowRulesWorker.name);
  }

  onModuleInit(): void {
    if (isWorkersDisabled()) return;
    const url = process.env.REDIS_URL;
    if (!url) throw new Error('REDIS_URL не задан');
    try {
      const created = createRulesWorker(url, (data, opts) => this.run(data, opts), this.logger);
      if (!created) return;
      this.connection = created.connection;
      this.worker = created.worker;
    } catch (error) {
      void this.onModuleDestroy();
      throw error;
    }
  }

  /** Правила события — по порядку документа, каждое в своей транзакции.
   *  Сбой одного правила не останавливает следующие; транзиентные ошибки БД
   *  на промежуточных попытках пробрасываются в BullMQ retry (`attempts: 3`),
   *  а на финальной попытке фиксируются в журнале и учитываются автоотключением. */
  async run(
    data: RuleJobData,
    opts?: { isFinalAttempt?: boolean },
  ): Promise<readonly RuleRunOutcome[]> {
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
          status: await this.runRule(data, ruleId, rules.get(ruleId), payload, opts),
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
    opts?: { isFinalAttempt?: boolean },
  ): Promise<WorkflowRuleRunStatus | 'duplicate'> {
    const { workflowId, recordKind, recordId, eventId } = data;
    // Повтор доставки/задания: запуск уже записан — второй раз не выполняем.
    if (await this.repo.findRun(ruleId, recordId, eventId)) return 'duplicate';
    const skip = await this.skipReason(workflowId, rule, payload);
    if (skip !== null) {
      return this.record({ data, ruleId, status: 'skipped', reason: skip, report: [] });
    }
    const enabled = rule!;
    // Проверка активности и видимости хоста для владельца правила (все категории записей).
    if (
      !(await canOwnerRunOnProjectHost(
        data,
        enabled.ownerId,
        payload,
        this.hostDeps(),
        enabled.event.kind,
      ))
    ) {
      return 'skipped';
    }
    const actor = enabled.ownerId ? { id: enabled.ownerId, permissions: [] } : SYSTEM_ACTOR;
    const host = conditionHostOf(recordKind, recordId, enabled.event.kind, payload);
    // Цепочка правил (#448/#1108): изменение сделано предыдущим правилом —
    // глубина на единицу больше. Шаг кнопки цепи проносит её дальше
    // (`via.kind='step', chain`), поэтому мост «правило → шаги кнопки цели →
    // правило» тоже упирается в `RULE_LIMITS.chain`.
    const chain = eventChainOf(payload) + 1;
    const runTx =
      typeof this.txRunner.runRetryable === 'function'
        ? this.txRunner.runRetryable.bind(this.txRunner)
        : this.txRunner.run.bind(this.txRunner);
    try {
      const outcome = await runTx(async (tx): Promise<WorkflowRuleRunStatus | 'duplicate'> => {
        await lockRuleHost(tx, data, enabled.event.kind, {
          engine: this.engine,
          projects: this.projects,
          registries: this.registries,
        });
        if (await this.repo.findRun(ruleId, recordId, eventId, tx)) return 'duplicate';
        // Правило сработало на конкретной записи-хозяине: формулы условий и шагов
        // читают сам хост в системном контексте (`trustHost: true`), не падая 404
        // на закрытых записях и не раскрывая чужие секретные/конфиденциальные источники.
        const runtime = await this.conditions.runtime(tx, host, actor, { trustHost: true });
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
          trustHost: true,
          owner: { kind: 'rule', id: enabled.id, name: enabled.name },
          depth: 0,
          chain,
          ...(data.eventRecord ? { eventRecord: data.eventRecord } : {}),
          transition: async (innerTx, record, choice, stepOpts) => {
            await this.engine.execute(innerTx, record.id, record.kind, actor, choice, {
              ...(stepOpts.form ? { form: stepOpts.form } : {}),
              automation: {
                depth: stepOpts.depth,
                runSteps: stepOpts.runSteps,
                ...(stepOpts.chain !== undefined ? { chain: stepOpts.chain } : {}),
                ...(stepOpts.budget ? { budget: stepOpts.budget } : {}),
                ...(stepOpts.sharedCache ? { sharedCache: stepOpts.sharedCache } : {}),
              },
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
      });
      return outcome;
    } catch (error) {
      // Строку запуска уже вставило другое задание: транзакция шагов
      // откатилась — ни эффектов, ни счёта сбоя, ни второй строки журнала.
      if (error instanceof RuleRunDuplicateError) return 'duplicate';
      // Транзиентные ошибки БД (deadlock, таймаут транзакции, обрыв соединения)
      // уходят в штатный retry BullMQ; на финальной попытке фиксируем сбой в журнале,
      // чтобы стабильно падающее правило (например, по таймауту P2028) автоотключалось.
      if (!opts?.isFinalAttempt && isTransientRuleError(error)) throw error;
      return this.fail(data, ruleId, enabled, error, payload);
    }
  }

  /** Почему правило не выполняется (null — выполнять): выключено в документе
   *  или автоотключением, изменение сделано автоматикой или пересчётом формул при
   *  `onAutomation: false`, цепочка правил длиннее `RULE_LIMITS.chain`. */
  private async skipReason(
    workflowId: string,
    rule: WorkflowRule | undefined,
    payload: Record<string, unknown>,
  ): Promise<WorkflowRuleRunReason | null> {
    if (!rule || rule.enabled === false) return { kind: 'disabled' };
    const state = await this.repo.stateOf(workflowId, rule.id);
    if (state?.disabledAt) return { kind: 'disabled' };
    const isAutomatic =
      payload['via'] !== undefined ||
      payload['formulaWrite'] === true ||
      payload['automatic'] === true;
    if (!rule.onAutomation && isAutomatic) return { kind: 'automation' };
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
    return recordRuleRun(this.txRunner, this.repo, entry);
  }

  /** Сбой правила: транзакция шагов уже откатилась; запись и автоотключение в отдельной tx. */
  private fail(
    data: RuleJobData,
    ruleId: string,
    rule: WorkflowRule,
    error: unknown,
    payload: Record<string, unknown>,
  ): Promise<'failed' | 'duplicate'> {
    return recordRuleFailure(
      {
        txRunner: this.txRunner,
        repo: this.repo,
        events: this.events,
        logger: this.logger,
        hostDeps: this.hostDeps(),
      },
      data,
      ruleId,
      rule,
      error,
      payload,
    );
  }

  private hostDeps() {
    return {
      projects: this.projects,
      roles: this.roles,
      profiles: this.profiles,
      tasks: this.tasks,
      letters: this.letters,
      registries: this.registries,
    };
  }

  async onModuleDestroy(): Promise<void> {
    const [worker, conn] = [this.worker, this.connection];
    this.worker = undefined;
    this.connection = undefined;
    try {
      await worker?.close();
    } finally {
      conn?.disconnect();
    }
  }
}
