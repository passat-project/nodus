import { Inject, Injectable, Optional, forwardRef } from '@nestjs/common';
import {
  ErrorCode,
  STEP_LIMITS,
  isCatalogStep,
  type CatalogStep,
  type RecordSelection,
  type StepFailureReason,
  type StepFieldWrite,
  type StepPeople,
  type StepText,
  type TransitionFormInput,
  type WorkflowNestedStep,
  type WorkflowStep,
} from '@nodus/contracts';

import { Prisma } from '../../../../generated/prisma/client.js';
import { AutomationContext } from '../../../../core/automation/automation-context.js';
import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import { DomainException } from '../../../../core/errors/domain-exception.js';
import { EventBus } from '../../../../core/events/event-bus.js';
import type { WorkflowActor } from '../../../../core/ports/workflow-entity.port.js';
import type { StepFieldValues } from '../../../../core/ports/workflow-step-target.port.js';
import {
  formulaHostFromSnapshot,
  type ConditionHost,
  type ConditionRecordData,
} from '../../../custom-fields/ports/condition-records.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../../custom-fields/ports/custom-field-registry.port.js';
import {
  FORMULA_CELLS,
  type FormulaCells,
} from '../../../custom-fields/ports/formula-cells.port.js';
import type { TransitionChoice } from '../../ports/workflow-engine.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../ports/process-catalog-reader.port.js';
import { ConditionEvaluator, type ConditionRuntime } from '../conditions/evaluator.service.js';
import { WorkflowStepTargetRegistry } from './step-target.registry.js';
import { stepWriteValues } from './step-write-values.js';
import { buildStepFailure, buildStepVia, reasonOf } from './step-runner.helpers.js';
import {
  runForEachStep,
  runLinkRecordsStep,
  runSetFieldsStep,
  runSetParticipantsStep,
  runTransitionRecordsStep,
} from './step-runner.mutations.js';
import {
  createTasksStep,
  type CreateTasksInput,
  type CreateTasksServices,
} from './create-tasks-step.js';
import { StepPickOptions } from './step-pick-options.service.js';
import { TaskTemplatesRepository } from '../../templates/task-templates.repository.js';
import {
  WORKFLOW_TASK_CREATOR,
  type WorkflowTaskCreator,
} from '../../../../core/ports/workflow-step-target.port.js';
import {
  REGISTRY_STEP_WRITER,
  type RegistryStepWriter,
} from '../../../registries/ports/registry-step-writer.port.js';
import {
  runAddRegistryRowStep,
  runDeleteRegistryRowStep,
  runUpdateRegistryRowStep,
} from './step-runner.registries.js';
import { runNotifyStep, runPostMessageStep } from './step-runner.notices.js';

/** Перевод записи шагом: движок исполняет кнопку цели от имени системы. */
export type StepTransitionFn = (
  tx: TransactionClient,
  record: { kind: 'task' | 'letter' | 'project'; id: string },
  choice: TransitionChoice,
  opts: { form?: TransitionFormInput; depth: number; runSteps: boolean; chain?: number },
) => Promise<void>;

/** Кнопка-хозяин шагов (или правило #448). */
export type StepOwner =
  | { kind: 'button'; buttonKind: 'transition' | 'action'; id: string; name: string }
  | { kind: 'rule'; id: string; name: string };

export interface StepRunContext {
  /** Запись, у которой нажали кнопку (для вложенных — запись цикла). */
  host: ConditionHost;
  /** Исходная запись-триггер всей цепочки шагов (сохраняется внутри `for_each`, #557). */
  triggerHost?: ConditionHost;
  /** Разделяемое состояние цепочки шагов (передача созданной задачи в следующий шаг, #557). */
  state?: { lastCreatedTask?: { id: string; name: string } };
  /** Нажавший; у правила — его владелец. */
  actor: WorkflowActor;
  /** Системное чтение хоста формулами (правила #448 и вложенные шаги `for_each`). */
  trustHost?: boolean;
  owner: StepOwner;
  /** Глубина каскада «перевод → шаги цели». */
  depth: number;
  /** Глубина цепочки правил (#448): сколько правил подряд привело к
   *  изменению. У шагов кнопки её нет — у кнопок свой каскад (`depth`). */
  chain?: number;
  /** «Запись события» правила (#463): задача, созданная из хозяина, у
   *  событий «созданная задача получила итог / вернулась в работу». */
  eventRecord?: { kind: 'task'; id: string };
  /** Окно дозаполнения шагов создания задач (#436) — только у нажатой кнопки. */
  inputs?: Readonly<Record<string, CreateTasksInput>>;
  transition: StepTransitionFn;
}

/** Что сделал шаг — журнал запусков правил (#448) и тесты. */
export interface StepReportEntry {
  step: string;
  kind: string;
  skipped: boolean;
  records: { kind: string; id: string }[];
}

type Host = ConditionHost;

/**
 * Исполнитель шагов каталога (#634, ADR-0037 п.6): по порядку списка, в
 * транзакции нажатия, от имени системы. Условие «если» и выборки — общая
 * выборка #635 (один вычислитель с проверками кнопок), формулы — #632.
 * Записи меняют модули-владельцы через порт `WorkflowStepTarget`; события
 * получают отметку источника (`AutomationContext` → `payload.via`).
 *
 * Ошибка шага — `WORKFLOW_STEP_FAILED` с номером шага и причиной: нажатие
 * откатывается целиком, частичного выполнения нет. Записи, которых нажавший
 * не видит, в причине не называются («видимость одна»).
 */
@Injectable()
export class StepRunner {
  constructor(
    private readonly conditions: ConditionEvaluator,
    private readonly targets: WorkflowStepTargetRegistry,
    private readonly events: EventBus,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly registry: CustomFieldRegistry,
    @Inject(WORKFLOW_TASK_CREATOR) creator: WorkflowTaskCreator,
    templates: TaskTemplatesRepository,
    picks: StepPickOptions,
    // Каталог типов (#463): форма создания типа шаблона — фильтр ввода формы
    // окна шага «Создать задачи по шаблону».
    @Inject(PROCESS_CATALOG_READER) catalog: ProcessCatalogReader,
    @Optional()
    @Inject(forwardRef(() => REGISTRY_STEP_WRITER))
    private readonly registryWriter?: RegistryStepWriter,
  ) {
    this.deps436 = { creator, templates, picks, catalog };
  }

  private readonly deps436: CreateTasksServices;

  async run(
    tx: TransactionClient,
    steps: readonly WorkflowStep[],
    ctx: StepRunContext,
  ): Promise<StepReportEntry[]> {
    const catalog = steps.filter(isCatalogStep);
    if (catalog.length === 0) return [];
    if (ctx.depth > STEP_LIMITS.cascadeDepth) {
      throw await this.failure(tx, ctx, '1', catalog[0]!.kind, 'cascade_too_deep', null);
    }
    const runCtx: StepRunContext = {
      ...ctx,
      triggerHost: ctx.triggerHost ?? ctx.host,
      state: ctx.state ?? {},
    };
    const report: StepReportEntry[] = [];
    let index = 0;
    for (const step of steps) {
      if (!isCatalogStep(step)) continue;
      index += 1;
      report.push(...(await this.runOne(tx, step, String(index), runCtx)));
    }
    return report;
  }

  /** @internal — вызывается из `runForEachStep` (`step-runner.mutations.ts`). */
  async runOne(
    tx: TransactionClient,
    step: CatalogStep | WorkflowNestedStep,
    path: string,
    ctx: StepRunContext,
  ): Promise<StepReportEntry[]> {
    const runtime = await this.conditions.runtime(
      tx,
      ctx.host,
      ctx.actor,
      ctx.trustHost ? { trustHost: true } : undefined,
    );
    if (step.condition && !(await runtime.conditionPasses(step.condition))) {
      return [{ step: path, kind: step.kind, skipped: true, records: [] }];
    }
    const via = buildStepVia(ctx, step.kind === 'transition' ? step.runTargetSteps : false);
    const noticeDeps = {
      events: this.events,
      people: this.people.bind(this),
      text: this.text.bind(this),
      failure: this.failure.bind(this),
    };
    return AutomationContext.run(via, async () => {
      switch (step.kind) {
        case 'set_fields':
          return [await runSetFieldsStep(this, this.targets, tx, step, path, ctx, runtime)];
        case 'set_participants':
          return [await runSetParticipantsStep(this, this.targets, tx, step, path, ctx, runtime)];
        case 'link_records':
          return [await runLinkRecordsStep(this, this.targets, tx, step, path, ctx, runtime)];
        case 'transition':
          return [await runTransitionRecordsStep(this, tx, step, path, ctx, runtime)];
        case 'for_each':
          return runForEachStep(this, tx, step, path, ctx, runtime);
        case 'notify':
          return [await runNotifyStep(noticeDeps, tx, step, path, ctx, via)];
        case 'post_message':
          return [await runPostMessageStep(noticeDeps, tx, step, path, ctx, via)];
        case 'create_tasks': {
          const created = await createTasksStep(this, this.deps436, tx, step, path, ctx, runtime);
          const last = created.records[created.records.length - 1];
          if (last && ctx.state) ctx.state.lastCreatedTask = { id: last.id, name: '' };
          return [created];
        }
        case 'add_registry_row':
          return [
            await runAddRegistryRowStep(
              this,
              this.registryWriter,
              this.targets,
              tx,
              step,
              path,
              ctx,
              runtime,
              via,
            ),
          ];
        case 'update_registry_row':
          return [
            await runUpdateRegistryRowStep(
              this,
              this.registryWriter,
              tx,
              step,
              path,
              ctx,
              runtime,
              via,
            ),
          ];
        case 'delete_registry_row':
          return [
            await runDeleteRegistryRowStep(
              this,
              this.registryWriter,
              tx,
              step,
              path,
              ctx,
              runtime,
              via,
            ),
          ];
      }
    });
  }

  // --- Общие части ------------------------------------------------------------

  /** Записи выборки шага; больше потолка — отказ, а не частичное выполнение.
   *  @internal — общая обвязка шагов (`step-runner.mutations.ts`). */
  async select(
    tx: TransactionClient,
    selection: RecordSelection,
    path: string,
    kind: string,
    ctx: StepRunContext,
    runtime: ConditionRuntime,
  ): Promise<ConditionRecordData[]> {
    const { records, overflowed } = await runtime.matching(selection);
    if (overflowed || records.length > STEP_LIMITS.records) {
      throw await this.failure(tx, ctx, path, kind, 'too_many_records', null);
    }
    // «Не трогать запись, из-за которой сработало» (#448): «прежние выданные
    // закрыть» не закрывает ту, которую только что выдали.
    return selection.excludeHost ? records.filter((record) => record.id !== ctx.host.id) : records;
  }

  /** Значения полей шага: формулы считаются по записи-хозяину шага. */
  /** @internal — общая обвязка шагов (create-tasks-step.ts): `stepWriteValues`. */
  values(
    tx: TransactionClient,
    writes: readonly StepFieldWrite[],
    path: string,
    kind: string,
    ctx: Pick<StepRunContext, 'host' | 'triggerHost' | 'state' | 'actor' | 'trustHost'>,
  ): Promise<StepFieldValues> {
    return stepWriteValues(
      {
        registry: this.registry,
        cells: this.cells,
        fail: (reason) => this.failure(tx, ctx, path, kind, reason, null),
      },
      tx,
      writes,
      ctx,
    );
  }

  /** @internal — общая обвязка шагов (create-tasks-step.ts). */
  async text(
    tx: TransactionClient,
    text: StepText,
    path: string,
    kind: string,
    ctx: Pick<StepRunContext, 'host' | 'triggerHost' | 'actor' | 'trustHost'>,
    limit: number = STEP_LIMITS.text,
  ): Promise<string> {
    if (text.kind === 'text') return text.text.trim();
    const evalHost = text.source === 'trigger' && ctx.triggerHost ? ctx.triggerHost : ctx.host;
    const hostData = formulaHostFromSnapshot(evalHost);
    const computed = await this.cells.evaluate(evalHost.kind, evalHost.id, text.formula, {
      actor: ctx.actor,
      tx,
      ...(ctx.trustHost || text.source === 'trigger' ? { trustHost: true } : {}),
      ...(hostData ? { hostData } : {}),
    });
    if (computed.error !== null) {
      throw await this.failure(tx, ctx, path, kind, 'formula_error', null);
    }
    const value = computed.value;
    return (value === null || value === undefined ? '' : String(value)).trim().slice(0, limit);
  }

  /** Люди источника — всегда через цель записи: «Сотрудники» тоже, иначе
   *  уволенный из списка получил бы уведомление (цель отбрасывает
   *  неактивных, аудит безопасности #634). Цели нет — никого. */
  /** @internal — общая обвязка шагов (create-tasks-step.ts). */
  async people(tx: TransactionClient, host: Host, source: StepPeople): Promise<string[]> {
    const target = this.targets.find(host.kind);
    return target?.resolvePeople ? target.resolvePeople(tx, host.id, source) : [];
  }

  /** Ошибка владельца записи → понятный отказ шага с этой записью.
   *  @internal — общая обвязка шагов (`step-runner.mutations.ts`). */
  async guard(
    tx: TransactionClient,
    ctx: StepRunContext,
    path: string,
    kind: string,
    record: ConditionRecordData,
    fallback: StepFailureReason,
    fn: () => Promise<void>,
  ): Promise<void> {
    try {
      await fn();
    } catch (error) {
      if (error instanceof DomainException) {
        if (error.code === ErrorCode.WORKFLOW_STEP_FAILED) throw error;
        throw await this.failure(tx, ctx, path, kind, reasonOf(error, fallback), record, error);
      }
      // Prisma-валидация (значение не того вида дошло до записи) — тот же
      // отказ «поле негодно»; прочие неожиданные ошибки не глотаем.
      if (!(error instanceof Prisma.PrismaClientValidationError)) throw error;
      throw await this.failure(tx, ctx, path, kind, 'field_invalid', record);
    }
  }

  /** @internal — общая обвязка шагов (create-tasks-step.ts). */
  failure(
    tx: TransactionClient,
    ctx: Pick<StepRunContext, 'host' | 'actor'>,
    path: string,
    kind: string,
    reason: StepFailureReason,
    record: ConditionRecordData | null,
    cause?: DomainException,
  ): Promise<DomainException> {
    return buildStepFailure(this.conditions, tx, ctx, path, kind, reason, record, cause);
  }
}
