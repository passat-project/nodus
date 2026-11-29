/* eslint-disable nodus-internal/max-lines-warn -- исполнитель каталога шагов #634: семь видов шагов и общая обвязка отказа — одна точка правды порядка и видимости причин */
import { Inject, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  STEP_LIMITS,
  WORKFLOW_EVENTS,
  customFieldIdOfKey,
  isCatalogStep,
  type AutomationVia,
  type CatalogStep,
  type RecordSelection,
  type StepFailureDetails,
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
import type {
  ConditionHost,
  ConditionRecordData,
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
import { ConditionEvaluator, type ConditionRuntime } from '../conditions/evaluator.service.js';
import { formOf, isDeadline, isPriority } from './step-field-values.js';
import { WorkflowStepTargetRegistry } from './step-target.registry.js';
import { detailOf, entry, reasonOf } from './step-runner.helpers.js';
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

/** Перевод записи шагом: движок исполняет кнопку цели от имени системы. */
export type StepTransitionFn = (
  tx: TransactionClient,
  record: { kind: 'task' | 'letter'; id: string },
  choice: TransitionChoice,
  opts: { form?: TransitionFormInput; depth: number; runSteps: boolean },
) => Promise<void>;

/** Кнопка-хозяин шагов (или правило #448). */
export type StepOwner =
  | { kind: 'button'; buttonKind: 'transition' | 'action'; id: string; name: string }
  | { kind: 'rule'; id: string; name: string };

export interface StepRunContext {
  /** Запись, у которой нажали кнопку (для вложенных — запись цикла). */
  host: ConditionHost;
  /** Нажавший; у правила — его владелец. */
  actor: WorkflowActor;
  owner: StepOwner;
  /** Глубина каскада «перевод → шаги цели». */
  depth: number;
  /** Глубина цепочки правил (#448): сколько правил подряд привело к
   *  изменению. У шагов кнопки её нет — у кнопок свой каскад (`depth`). */
  chain?: number;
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
  ) {
    this.deps436 = { creator, templates, picks };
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
    const report: StepReportEntry[] = [];
    let index = 0;
    for (const step of steps) {
      if (!isCatalogStep(step)) continue;
      index += 1;
      report.push(...(await this.runOne(tx, step, String(index), ctx)));
    }
    return report;
  }

  private async runOne(
    tx: TransactionClient,
    step: CatalogStep | WorkflowNestedStep,
    path: string,
    ctx: StepRunContext,
  ): Promise<StepReportEntry[]> {
    const runtime = await this.conditions.runtime(tx, ctx.host, ctx.actor);
    if (step.condition && !(await runtime.conditionPasses(step.condition))) {
      return [{ step: path, kind: step.kind, skipped: true, records: [] }];
    }
    const via = this.viaOf(ctx, step.kind === 'transition' ? step.runTargetSteps : false);
    return AutomationContext.run(via, async () => {
      switch (step.kind) {
        case 'set_fields':
          return [await this.setFields(tx, step, path, ctx, runtime)];
        case 'set_participants':
          return [await this.setParticipants(tx, step, path, ctx, runtime)];
        case 'link_records':
          return [await this.link(tx, step, path, ctx, runtime)];
        case 'transition':
          return [await this.transitionRecords(tx, step, path, ctx, runtime)];
        case 'for_each':
          return this.forEach(tx, step, path, ctx, runtime);
        case 'notify':
          return [await this.notify(tx, step, path, ctx, via)];
        case 'post_message':
          return [await this.postMessage(tx, step, path, ctx, via)];
        case 'create_tasks':
          return [await createTasksStep(this, this.deps436, tx, step, path, ctx, runtime)];
      }
    });
  }

  private viaOf(ctx: StepRunContext, cascade: boolean): AutomationVia {
    if (ctx.owner.kind === 'rule') {
      return {
        kind: 'rule',
        ruleId: ctx.owner.id,
        ruleName: ctx.owner.name,
        sourceKind: ctx.host.kind,
        sourceId: ctx.host.id,
        cascade,
        // Цепочка правил: следующее правило увидит глубину на единицу больше.
        chain: ctx.chain ?? 1,
      };
    }
    return {
      kind: 'step',
      buttonKind: ctx.owner.buttonKind,
      buttonId: ctx.owner.id,
      buttonName: ctx.owner.name,
      sourceKind: ctx.host.kind,
      sourceId: ctx.host.id,
      actorId: ctx.actor.id,
      cascade,
    };
  }

  // --- Шаги ------------------------------------------------------------------

  private async setFields(
    tx: TransactionClient,
    step: Extract<CatalogStep, { kind: 'set_fields' }>,
    path: string,
    ctx: StepRunContext,
    runtime: ConditionRuntime,
  ): Promise<StepReportEntry> {
    const records = await this.select(tx, step.target, path, step.kind, ctx, runtime);
    const values = await this.values(tx, step.writes, path, step.kind, ctx);
    for (const record of records) {
      const target = this.targets.find(record.kind);
      if (!target) {
        throw await this.failure(tx, ctx, path, step.kind, 'record_unsupported', record);
      }
      await this.guard(tx, ctx, path, step.kind, record, 'field_invalid', () =>
        target.writeFields(tx, record.id, values, { actorId: ctx.actor.id }),
      );
    }
    return entry(path, step.kind, records);
  }

  private async setParticipants(
    tx: TransactionClient,
    step: Extract<CatalogStep, { kind: 'set_participants' }>,
    path: string,
    ctx: StepRunContext,
    runtime: ConditionRuntime,
  ): Promise<StepReportEntry> {
    const records = await this.select(tx, step.target, path, step.kind, ctx, runtime);
    const assignee = step.assignee ? await this.people(tx, ctx.host, step.assignee) : null;
    if (assignee !== null && assignee.length === 0) {
      throw await this.failure(tx, ctx, path, step.kind, 'people_empty', null);
    }
    const coexecutorIds = step.coexecutors ? await this.people(tx, ctx.host, step.coexecutors) : [];
    const observerIds = step.observers ? await this.people(tx, ctx.host, step.observers) : [];
    for (const record of records) {
      const target = this.targets.find(record.kind);
      if (!target?.changeParticipants) {
        throw await this.failure(tx, ctx, path, step.kind, 'record_unsupported', record);
      }
      await this.guard(tx, ctx, path, step.kind, record, 'field_invalid', () =>
        target.changeParticipants!(
          tx,
          record.id,
          {
            ...(assignee ? { assigneeId: assignee[0]! } : {}),
            coexecutorIds,
            observerIds,
          },
          { actorId: ctx.actor.id },
        ),
      );
    }
    return entry(path, step.kind, records);
  }

  private async link(
    tx: TransactionClient,
    step: Extract<CatalogStep, { kind: 'link_records' }>,
    path: string,
    ctx: StepRunContext,
    runtime: ConditionRuntime,
  ): Promise<StepReportEntry> {
    const target = this.targets.find(ctx.host.kind);
    if (ctx.host.kind !== 'task' || !target?.link) {
      throw await this.failure(tx, ctx, path, step.kind, 'record_unsupported', null);
    }
    const records = (await this.select(tx, step.target, path, step.kind, ctx, runtime)).filter(
      (record) => record.id !== ctx.host.id,
    );
    for (const record of records) {
      if (record.kind !== 'task') {
        throw await this.failure(tx, ctx, path, step.kind, 'record_unsupported', record);
      }
      const [from, to] =
        step.direction === 'out' ? [ctx.host.id, record.id] : [record.id, ctx.host.id];
      await target.link(tx, from, to, step.relation, { actorId: ctx.actor.id });
    }
    return entry(path, step.kind, records);
  }

  private async transitionRecords(
    tx: TransactionClient,
    step: Extract<CatalogStep, { kind: 'transition' }>,
    path: string,
    ctx: StepRunContext,
    runtime: ConditionRuntime,
  ): Promise<StepReportEntry> {
    const selected = await this.select(tx, step.target, path, step.kind, ctx, runtime);
    // Кнопка конкретного типа: записи других типов шаг не трогает. Закрытые
    // записи пропускаются — им «закрываться» уже некуда.
    const records: ConditionRecordData[] = [];
    for (const record of selected) {
      if (step.to.kind === 'button' && record.typeId !== step.to.typeId) continue;
      if (await runtime.isClosed(record)) continue;
      records.push(record);
    }
    const values = await this.values(tx, step.writes, path, step.kind, ctx);
    const form = formOf(values, step.comment);
    const choice: TransitionChoice =
      step.to.kind === 'button'
        ? { transitionId: step.to.transitionId }
        : { systemState: 'closed', outcome: step.to.outcome };
    for (const record of records) {
      if (record.kind !== 'task' && record.kind !== 'letter') {
        throw await this.failure(tx, ctx, path, step.kind, 'record_unsupported', record);
      }
      const kind = record.kind;
      await this.guard(tx, ctx, path, step.kind, record, 'blocked', () =>
        ctx.transition(tx, { kind, id: record.id }, choice, {
          ...(form ? { form } : {}),
          depth: ctx.depth + 1,
          runSteps: step.runTargetSteps,
        }),
      );
    }
    return entry(path, step.kind, records);
  }

  private async forEach(
    tx: TransactionClient,
    step: Extract<CatalogStep, { kind: 'for_each' }>,
    path: string,
    ctx: StepRunContext,
    runtime: ConditionRuntime,
  ): Promise<StepReportEntry[]> {
    const records = await this.select(tx, step.target, path, step.kind, ctx, runtime);
    const report: StepReportEntry[] = [entry(path, step.kind, records)];
    for (const record of records) {
      if (record.kind !== 'task' && record.kind !== 'letter') {
        throw await this.failure(tx, ctx, path, step.kind, 'record_unsupported', record);
      }
      // Окно спрашивает только шаги верхнего уровня: вложенным ввод не положен.
      const host = { kind: record.kind, id: record.id };
      const nested: StepRunContext = { ...ctx, host, inputs: undefined };
      for (const [index, child] of step.steps.entries()) {
        report.push(...(await this.runOne(tx, child, `${path}.${index + 1}`, nested)));
      }
    }
    return report;
  }

  private async notify(
    tx: TransactionClient,
    step: Extract<CatalogStep, { kind: 'notify' }>,
    path: string,
    ctx: StepRunContext,
    via: AutomationVia,
  ): Promise<StepReportEntry> {
    const hostKind = await this.noticeHost(tx, ctx, path, step.kind);
    const recipients = new Set<string>();
    for (const source of step.recipients) {
      for (const userId of await this.people(tx, ctx.host, source)) recipients.add(userId);
    }
    // Больше потолка — отказ, а не тихое усечение: часть адресатов не должна
    // остаться без уведомления из-за настроенного шага.
    if (recipients.size > STEP_LIMITS.people) {
      throw await this.failure(tx, ctx, path, step.kind, 'too_many_records', null);
    }
    const recipientIds = [...recipients];
    const text = await this.text(tx, step.text, path, step.kind, ctx);
    if (recipientIds.length > 0 && text.length > 0) {
      await this.events.emit(
        tx,
        WORKFLOW_EVENTS.STEP_NOTICE,
        { recordKind: hostKind, recordId: ctx.host.id, recipientIds, text, via },
        { actorId: ctx.actor.id, aggregateType: hostKind, aggregateId: ctx.host.id },
      );
    }
    return entry(path, step.kind, []);
  }

  private async postMessage(
    tx: TransactionClient,
    step: Extract<CatalogStep, { kind: 'post_message' }>,
    path: string,
    ctx: StepRunContext,
    via: AutomationVia,
  ): Promise<StepReportEntry> {
    const hostKind = await this.noticeHost(tx, ctx, path, step.kind);
    const text = await this.text(tx, step.text, path, step.kind, ctx);
    if (text.length > 0) {
      await this.events.emit(
        tx,
        WORKFLOW_EVENTS.STEP_MESSAGE,
        {
          to: step.to,
          recordKind: hostKind,
          recordId: ctx.host.id,
          authorId: ctx.actor.id,
          text,
          via,
        },
        { actorId: ctx.actor.id, aggregateType: hostKind, aggregateId: ctx.host.id },
      );
    }
    return entry(path, step.kind, []);
  }

  // --- Общие части ------------------------------------------------------------

  /** Записи выборки шага; больше потолка — отказ, а не частичное выполнение. */
  private async select(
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
  /** @internal — общая обвязка шагов (create-tasks-step.ts). */
  async values(
    tx: TransactionClient,
    writes: readonly StepFieldWrite[],
    path: string,
    kind: string,
    ctx: StepRunContext,
  ): Promise<StepFieldValues> {
    if (writes.length === 0) return {};
    const definitions = new Map(
      (await this.registry.definitions({}, tx)).map((definition) => [definition.id, definition]),
    );
    const customFields: Record<string, unknown> = {};
    const result: { deadline?: string | null; priority?: StepFieldValues['priority'] } = {};
    for (const write of writes) {
      const fieldId = customFieldIdOfKey(write.field);
      const definition = fieldId !== null ? definitions.get(fieldId) : undefined;
      let value: unknown;
      if (write.value.kind === 'value') {
        value = write.value.value;
      } else {
        const computed = await this.cells.evaluate(
          ctx.host.kind,
          ctx.host.id,
          write.value.formula,
          {
            actor: ctx.actor,
            tx,
            ...(definition ? { fieldId: definition.id, fieldType: definition.type } : {}),
          },
        );
        if (computed.error !== null) {
          throw await this.failure(tx, ctx, path, kind, 'formula_error', null);
        }
        value = computed.value ?? null;
      }
      // Системные поля проверяются здесь: значение формулы могло не совпасть
      // с типом (срок — ISO-момент, приоритет — словарь задачи), а писать
      // негодное в окно/писатель нельзя (аудит безопасности #634).
      if (fieldId !== null) customFields[fieldId] = value;
      else if (write.field === 'deadline' && isDeadline(value)) result.deadline = value;
      else if (write.field === 'priority' && isPriority(value)) result.priority = value;
      else throw await this.failure(tx, ctx, path, kind, 'field_invalid', null);
    }
    return Object.keys(customFields).length > 0 ? { ...result, customFields } : result;
  }

  /** @internal — общая обвязка шагов (create-tasks-step.ts). */
  async text(
    tx: TransactionClient,
    text: StepText,
    path: string,
    kind: string,
    ctx: StepRunContext,
  ): Promise<string> {
    if (text.kind === 'text') return text.text.trim();
    const computed = await this.cells.evaluate(ctx.host.kind, ctx.host.id, text.formula, {
      actor: ctx.actor,
      tx,
    });
    if (computed.error !== null) {
      throw await this.failure(tx, ctx, path, kind, 'formula_error', null);
    }
    const value = computed.value;
    return (value === null || value === undefined ? '' : String(value))
      .trim()
      .slice(0, STEP_LIMITS.text);
  }

  /** Люди источника — всегда через цель записи: «Сотрудники» тоже, иначе
   *  уволенный из списка получил бы уведомление (цель отбрасывает
   *  неактивных, аудит безопасности #634). Цели нет — никого. */
  /** @internal — общая обвязка шагов (create-tasks-step.ts). */
  async people(tx: TransactionClient, host: Host, source: StepPeople): Promise<string[]> {
    const target = this.targets.find(host.kind);
    return target?.resolvePeople ? target.resolvePeople(tx, host.id, source) : [];
  }

  /** «Уведомить» и «Написать в чат» работают только у задачи и письма:
   *  события `workflow.step_notice`/`step_message` несут `recordKind` этих
   *  двух видов (у папки нет ни чата записи, ни ролей участников). Правило с
   *  хостом-папкой получает отказ шага, а не тихий пропуск — настройка,
   *  которую движок принял бы, но не исполнил, недопустима. */
  private async noticeHost(
    tx: TransactionClient,
    ctx: StepRunContext,
    path: string,
    kind: string,
  ): Promise<'task' | 'letter'> {
    const host = ctx.host.kind;
    if (host === 'task' || host === 'letter') return host;
    throw await this.failure(tx, ctx, path, kind, 'record_unsupported', null);
  }

  /** Ошибка владельца записи → понятный отказ шага с этой записью. */
  private async guard(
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
  async failure(
    tx: TransactionClient,
    ctx: StepRunContext,
    path: string,
    kind: string,
    reason: StepFailureReason,
    record: ConditionRecordData | null,
    cause?: DomainException,
  ): Promise<DomainException> {
    let visible = false;
    if (record) {
      const runtime = await this.conditions.runtime(tx, ctx.host, ctx.actor);
      visible = (await runtime.visibleOf([record])).has(record.id);
    }
    const details: StepFailureDetails = {
      step: path,
      stepKind: kind,
      reason,
      record:
        record && visible
          ? {
              id: record.id,
              entityKind: record.kind as NonNullable<StepFailureDetails['record']>['entityKind'],
              name: record.name,
            }
          : null,
      hiddenRecord: record !== null && !visible,
      ...(cause && visible ? { detail: detailOf(cause) } : {}),
    };
    return new DomainException(ErrorCode.WORKFLOW_STEP_FAILED, `Step ${path} failed: ${reason}`, {
      ...details,
    });
  }
}
