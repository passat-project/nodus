import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import {
  PROJECT_EVENTS,
  REGISTRY_EVENTS,
  TASK_EVENTS,
  WORKFLOW_EVENTS,
  registryRowCreatedEventPayloadSchema,
  registryRowDeletedEventPayloadSchema,
  registryRowUpdatedEventPayloadSchema,
  type DomainEvent,
} from '@nodus/contracts';

import { AutomationContext } from '../../../core/automation/automation-context.js';
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import { LetterFormulaService } from '../letters/letter-formula.service.js';
import { LetterFormulaRecalcQueue } from './letter-formula-recalc.queue.js';
import {
  LETTER_FORMULA_HOST_BATCH,
  materializeLetterTypes,
  materializeLettersBySourceRef,
  recalcLetterFormulaCellsInProject,
} from './letter-formula-registry.helpers.js';

/**
 * Общий исполнитель пересчёта формул писем по событиям реестров и смены видимости
 * (#636): пересчитывает `formula_cells` и рематериализует `default_formula` в порядке `id ASC`;
 * тяжёлые волны выносит в BullMQ (`LetterFormulaRecalcQueue`).
 */
@Injectable()
export class LetterFormulaRegistryRunner {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: LetterFormulaService,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
    @Optional() private readonly queue?: LetterFormulaRecalcQueue,
  ) {
    this.logger.setContext(LetterFormulaRegistryRunner.name);
  }

  /** Ставит тяжёлый пересчёт в BullMQ (при готовой очереди) или выполняет синхронно в тестах. */
  async enqueueOrRun(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (this.queue?.isReady()) {
      await this.queue.enqueue(event);
      return;
    }
    await this.processQueuedEvent(event);
  }

  /** Точка входа воркера `LetterFormulaRecalcWorker` (и синхронного fallback). */
  async processQueuedEvent(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    await AutomationContext.runWithEventVia(event.payload, async () => {
      const actorId = event.actorId ?? null;
      if (event.type === REGISTRY_EVENTS.UPDATED || event.type === REGISTRY_EVENTS.ARCHIVED) {
        const registryId = event.payload.registryId;
        if (typeof registryId === 'string') await this.runForRegistryAccess(registryId, actorId);
        return;
      }
      if (event.type === WORKFLOW_EVENTS.TYPE_UPDATED) {
        await this.runForTaskTypeVisibility(actorId);
        return;
      }
      if (event.type === PROJECT_EVENTS.UPDATED && typeof event.payload.projectId === 'string') {
        await this.runForSourceVisibilityChange('project', event.payload.projectId, actorId);
        return;
      }
      if (
        (event.type === TASK_EVENTS.UPDATED || event.type === TASK_EVENTS.TYPE_CHANGED) &&
        typeof event.payload.taskId === 'string'
      ) {
        await this.runForSourceVisibilityChange('task', event.payload.taskId, actorId);
      }
    });
  }

  async run(
    registryId: string,
    rowId: string,
    includeRowRefs: boolean,
    actorId: string | null,
  ): Promise<void> {
    const refs = [
      ...(await this.cells.dependentCellsByDepKey(`registry:${registryId}`)),
      ...(includeRowRefs
        ? [
            ...(await this.cells.dependentCellsByDepPrefix(`v:registry_row:${rowId}:`)),
            ...(await this.cells.dependentCellsByDepKey(`system:registry_row:${rowId}`)),
          ]
        : []),
    ];
    const hosts = [
      ...new Set(refs.filter((c) => c.hostKind === 'letter').map((c) => c.hostId)),
    ].sort();
    if (hosts.length === 0) return;
    this.logger.debug(
      { registryId, rowId, count: hosts.length },
      'Пересчёт формул писем после изменения строки реестра',
    );
    await this.recalcHostList(hosts, actorId);
  }

  /** Смена прав доступа или архивация реестра: очищает материализованные формулы писем. */
  async runForRegistryAccess(registryId: string, actorId: string | null): Promise<void> {
    const attrRefs = this.cells.registryRowAttrNumbers
      ? (
          await Promise.all(
            (await this.cells.registryRowAttrNumbers(registryId)).map((num) =>
              this.cells.dependentCellsByAttrNumber(num),
            ),
          )
        ).flat()
      : [
          ...(await this.cells.dependentCellsByDepPrefix('v:registry_row:')),
          ...(await this.cells.dependentCellsByDepPrefix('system:registry_row:')),
        ];
    const refs = [
      ...(await this.cells.dependentCellsByDepKey(`registry:${registryId}`)),
      ...attrRefs,
    ];
    const hosts = [
      ...new Set(refs.filter((c) => c.hostKind === 'letter').map((c) => c.hostId)),
    ].sort();
    await this.recalcHostList(hosts, actorId);
    if (this.cells.bindingTargetsForChange) {
      const targets = await this.cells.bindingTargetsForChange({
        targetKind: 'process_type',
        registryId,
      });
      await materializeLetterTypes(
        this.txRunner,
        this.formulas,
        targets.map((t) => t.targetId),
        actorId,
      );
    }
  }

  /** Перевод типа задач в ограниченный доступ: пересчитывает `formula_cells` и `default_formula`. */
  async runForTaskTypeVisibility(actorId: string | null): Promise<void> {
    const refs = [
      ...(await this.cells.dependentCellsByDepPrefix('v:task:')),
      ...(await this.cells.dependentCellsByDepPrefix('system:task:')),
    ];
    const hosts = [
      ...new Set(refs.filter((c) => c.hostKind === 'letter').map((c) => c.hostId)),
    ].sort();
    await this.recalcHostList(hosts, actorId);
    if (this.cells.bindingTargetsForChange) {
      const refTargets = await this.cells.bindingTargetsForChange({
        targetKind: 'process_type',
        sourceKind: 'ref',
      });
      await materializeLetterTypes(
        this.txRunner,
        this.formulas,
        refTargets.map((t) => t.targetId),
        actorId,
      );
    }
  }

  /**
   * Смена видимости проекта или задачи: пересчитывает `formula_cells` зависимых писем
   * (вкл. письма самого проекта, чьи формулы ссылались на задачи/папки/реестры внутри него)
   * и рематериализует `default_formula` по `ref`, `project` и `registry_lookup`.
   */
  async runForSourceVisibilityChange(
    sourceKind: 'project' | 'task',
    sourceId: string,
    actorId: string | null,
  ): Promise<void> {
    const depRefs = [
      ...(await this.cells.dependentCellsByDepPrefix(`v:${sourceKind}:${sourceId}:`)),
      ...(await this.cells.dependentCellsByDepKey(`system:${sourceKind}:${sourceId}`)),
    ];
    const hosts = [
      ...new Set(depRefs.filter((c) => c.hostKind === 'letter').map((c) => c.hostId)),
    ].sort();
    await this.recalcHostList(hosts, actorId);
    if (sourceKind === 'project') {
      await recalcLetterFormulaCellsInProject(this.txRunner, this.formulas, sourceId, actorId);
    }
    if (!this.cells.bindingTargetsForChange) return;
    const queries =
      sourceKind === 'project'
        ? [
            this.cells.bindingTargetsForChange({ targetKind: 'process_type', sourceKind: 'ref' }),
            this.cells.bindingTargetsForChange({
              targetKind: 'process_type',
              sourceKind: 'registry_lookup',
            }),
            this.cells.bindingTargetsForChange({
              targetKind: 'process_type',
              sourceKind: 'project',
            }),
          ]
        : [this.cells.bindingTargetsForChange({ targetKind: 'process_type', sourceKind: 'ref' })];
    const typeIds = [...new Set((await Promise.all(queries)).flat().map((t) => t.targetId))];
    await materializeLettersBySourceRef(
      this.txRunner,
      this.formulas,
      typeIds,
      sourceKind,
      sourceId,
      actorId,
    );
  }

  private async recalcHostList(hosts: readonly string[], actorId: string | null): Promise<void> {
    const sorted = [...new Set(hosts)].sort();
    for (let i = 0; i < sorted.length; i += LETTER_FORMULA_HOST_BATCH) {
      const batch = sorted.slice(i, i + LETTER_FORMULA_HOST_BATCH);
      await this.txRunner.run(async (tx) => {
        for (const hostId of batch) {
          await this.formulas.recalcCells(tx, actorId, hostId, [], 1);
        }
      });
    }
  }
}

/** Новая строка реестра: пересчитывает письма с ВПР по этому реестру. */
@Injectable()
export class LetterFormulaRegistryCreatedHandler {
  static readonly eventType = REGISTRY_EVENTS.ROW_CREATED;
  constructor(private readonly runner: LetterFormulaRegistryRunner) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = registryRowCreatedEventPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    await AutomationContext.runWithEventVia(event.payload, () =>
      this.runner.run(parsed.data.registryId, parsed.data.rowId, false, event.actorId ?? null),
    );
  }
}

/** Изменение строки реестра: пересчитывает письма с ВПР и ссылками на эту строку. */
@Injectable()
export class LetterFormulaRegistryUpdatedHandler {
  static readonly eventType = REGISTRY_EVENTS.ROW_UPDATED;
  constructor(private readonly runner: LetterFormulaRegistryRunner) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = registryRowUpdatedEventPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    await AutomationContext.runWithEventVia(event.payload, () =>
      this.runner.run(parsed.data.registryId, parsed.data.rowId, true, event.actorId ?? null),
    );
  }
}

/** Удаление строки реестра: пересчитывает письма с ВПР и ссылками на удалённую строку. */
@Injectable()
export class LetterFormulaRegistryDeletedHandler {
  static readonly eventType = REGISTRY_EVENTS.ROW_DELETED;
  constructor(private readonly runner: LetterFormulaRegistryRunner) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = registryRowDeletedEventPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    await AutomationContext.runWithEventVia(event.payload, () =>
      this.runner.run(parsed.data.registryId, parsed.data.rowId, true, event.actorId ?? null),
    );
  }
}

/** Смена прав доступа или архивация реестра: очищает материализованные формулы писем. */
@Injectable()
export class LetterFormulaRegistryMetaHandler {
  static readonly eventTypes = [REGISTRY_EVENTS.UPDATED, REGISTRY_EVENTS.ARCHIVED] as const;
  constructor(private readonly runner: LetterFormulaRegistryRunner) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const registryId = event.payload.registryId;
    if (typeof registryId !== 'string') return;
    const fields = Array.isArray(event.payload.fields) ? event.payload.fields : [];
    const accessChanged =
      event.type === REGISTRY_EVENTS.ARCHIVED ||
      fields.includes('accessJson') ||
      fields.includes('archivedAt');
    if (!accessChanged) return;
    await this.runner.enqueueOrRun(event);
  }
}

/** Перевод типа задач в ограниченный доступ: пересчитывает зависимые формулы писем. */
@Injectable()
export class LetterFormulaTypeVisibilityHandler {
  static readonly eventType = WORKFLOW_EVENTS.TYPE_UPDATED;
  constructor(private readonly runner: LetterFormulaRegistryRunner) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const fields = Array.isArray(event.payload.fields) ? event.payload.fields : [];
    const visChanged = fields.some(
      (f) => f === 'config.taskVisibility' || f === 'config.access' || f === 'taskVisibility',
    );
    if (!visChanged) return;
    await this.runner.enqueueOrRun(event);
  }
}
