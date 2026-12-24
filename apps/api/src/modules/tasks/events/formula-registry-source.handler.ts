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
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import { TaskFormulaService } from '../tasks/task-formula.service.js';
import { recalcTaskHosts, taskHosts } from './formula-source.helpers.js';
import { TaskFormulaRecalcQueue } from './task-formula-recalc.queue.js';
import {
  TASK_FORMULA_HOST_BATCH,
  materializeTasksByProjectRef,
  materializeTasksByTaskRef,
  materializeTasksByTypeIds,
  recalcTaskFormulaCellsInProject,
  resolveRefFieldIdsFromRegistry,
} from './task-formula-registry.helpers.js';

/**
 * Общий исполнитель пересчёта формул задач по событиям реестров, смены видимости типов
 * и скрытия задач (#636): пересчитывает `formula_cells` и рематериализует `default_formula`
 * в детерминированном порядке `id ASC`; тяжёлые волны выносит в BullMQ (`TaskFormulaRecalcQueue`).
 */
@Injectable()
export class TaskFormulaRegistryRunner {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: TaskFormulaService,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
    @Optional() private readonly queue?: TaskFormulaRecalcQueue,
    @Optional() @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields?: CustomFieldRegistry,
  ) {
    this.logger.setContext(TaskFormulaRegistryRunner.name);
  }

  /** Ставит тяжёлый пересчёт в BullMQ (при готовой очереди) или выполняет синхронно в тестах. */
  async enqueueOrRun(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (this.queue?.isReady()) {
      await this.queue.enqueue(event);
      return;
    }
    await this.processQueuedEvent(event);
  }

  /** Точка входа воркера `TaskFormulaRecalcWorker` (и синхронного fallback). */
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
      if (
        (event.type === TASK_EVENTS.UPDATED || event.type === TASK_EVENTS.TYPE_CHANGED) &&
        typeof event.payload.taskId === 'string'
      ) {
        await this.runForTaskVisibilityChange(event.payload.taskId, actorId);
        return;
      }
      if (event.type === PROJECT_EVENTS.UPDATED && typeof event.payload.projectId === 'string') {
        await this.runForProjectVisibilityChange(event.payload.projectId, actorId);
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
    const hosts = taskHosts(refs);
    if (hosts.length === 0) return;
    this.logger.debug(
      { registryId, rowId, count: hosts.length },
      'Пересчёт формул задач после изменения строки реестра',
    );
    await this.recalcHostList(hosts, actorId);
  }

  /** Пересчитывает задачи с ВПР и ссылками при смене доступа или архивации реестра. */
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
    await this.recalcHostList(taskHosts(refs), actorId);
    if (this.cells.bindingTargetsForChange) {
      const targets = await this.cells.bindingTargetsForChange({
        targetKind: 'process_type',
        registryId,
      });
      await materializeTasksByTypeIds(
        this.txRunner,
        this.formulas,
        targets.map((t) => t.targetId),
        actorId,
      );
    }
  }

  /** Пересчитывает `formula_cells` и `default_formula` задач при смене `taskVisibility` типа. */
  async runForTaskTypeVisibility(actorId: string | null): Promise<void> {
    const refs = [
      ...(await this.cells.dependentCellsByDepPrefix('v:task:')),
      ...(await this.cells.dependentCellsByDepPrefix('system:task:')),
      ...(await this.cells.dependentCellsByDepPrefix('parent:task:')),
      ...(await this.cells.dependentCellsByDepPrefix('subtasks:')),
      ...(await this.cells.dependentCellsByDepPrefix('nodetasks:')),
      ...(await this.cells.dependentCellsByDepPrefix('rel:')),
    ];
    await this.recalcHostList(taskHosts(refs), actorId);
    if (this.cells.bindingTargetsForChange) {
      const [parentTargets, refTargets] = await Promise.all([
        this.cells.bindingTargetsForChange({ targetKind: 'process_type', sourceKind: 'parent' }),
        this.cells.bindingTargetsForChange({ targetKind: 'process_type', sourceKind: 'ref' }),
      ]);
      const typeIds = [...new Set([...parentTargets, ...refTargets].map((t) => t.targetId))];
      await materializeTasksByTypeIds(this.txRunner, this.formulas, typeIds, actorId);
    }
  }

  /** Рематериализует `default_formula` дочерних и ссылающихся задач при скрытии/переносе/смене типа задачи. */
  async runForTaskVisibilityChange(taskId: string, actorId: string | null): Promise<void> {
    if (!this.cells.bindingTargetsForChange) return;
    const [parentTargets, refTargets, refFieldIds] = await Promise.all([
      this.cells.bindingTargetsForChange({ targetKind: 'process_type', sourceKind: 'parent' }),
      this.cells.bindingTargetsForChange({ targetKind: 'process_type', sourceKind: 'ref' }),
      resolveRefFieldIdsFromRegistry(this.customFields, 'task'),
    ]);
    await materializeTasksByTaskRef(
      this.txRunner,
      this.formulas,
      parentTargets.map((t) => t.targetId),
      refTargets.map((t) => t.targetId),
      taskId,
      actorId,
      refFieldIds,
    );
  }

  /** Смена видимости проекта: пересчитывает `formula_cells` (вкл. задачи с ВПР) и `default_formula` батчами. */
  async runForProjectVisibilityChange(projectId: string, actorId: string | null): Promise<void> {
    const refs = [
      ...(await this.cells.dependentCellsByDepPrefix(`v:project:${projectId}:`)),
      ...(await this.cells.dependentCellsByDepKey(`system:project:${projectId}`)),
    ];
    await this.recalcHostList(taskHosts(refs), actorId);
    await recalcTaskFormulaCellsInProject(this.txRunner, this.formulas, projectId, actorId);
    if (!this.cells.bindingTargetsForChange) return;
    const [refTargets, projTargets, vprTargets, refFieldIds] = await Promise.all([
      this.cells.bindingTargetsForChange({ targetKind: 'process_type', sourceKind: 'ref' }),
      this.cells.bindingTargetsForChange({ targetKind: 'process_type', sourceKind: 'project' }),
      this.cells.bindingTargetsForChange({
        targetKind: 'process_type',
        sourceKind: 'registry_lookup',
      }),
      resolveRefFieldIdsFromRegistry(this.customFields, 'project'),
    ]);
    const typeIds = [
      ...new Set([...refTargets, ...projTargets, ...vprTargets].map((t) => t.targetId)),
    ];
    await materializeTasksByProjectRef(
      this.txRunner,
      this.formulas,
      typeIds,
      projectId,
      actorId,
      refFieldIds,
    );
  }

  private async recalcHostList(hosts: readonly string[], actorId: string | null): Promise<void> {
    const sorted = [...new Set(hosts)].sort();
    for (let i = 0; i < sorted.length; i += TASK_FORMULA_HOST_BATCH) {
      const batch = sorted.slice(i, i + TASK_FORMULA_HOST_BATCH);
      await this.txRunner.run((tx) => recalcTaskHosts(this.formulas, tx, actorId, batch, 1));
    }
  }
}

/** Новая строка реестра: пересчитывает задачи с ВПР по этому реестру. */
@Injectable()
export class TaskFormulaRegistryCreatedHandler {
  static readonly eventType = REGISTRY_EVENTS.ROW_CREATED;
  constructor(private readonly runner: TaskFormulaRegistryRunner) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = registryRowCreatedEventPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    await AutomationContext.runWithEventVia(event.payload, () =>
      this.runner.run(parsed.data.registryId, parsed.data.rowId, false, event.actorId ?? null),
    );
  }
}

/** Изменение строки реестра: пересчитывает задачи с ВПР и ссылками на эту строку. */
@Injectable()
export class TaskFormulaRegistryUpdatedHandler {
  static readonly eventType = REGISTRY_EVENTS.ROW_UPDATED;
  constructor(private readonly runner: TaskFormulaRegistryRunner) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = registryRowUpdatedEventPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    await AutomationContext.runWithEventVia(event.payload, () =>
      this.runner.run(parsed.data.registryId, parsed.data.rowId, true, event.actorId ?? null),
    );
  }
}

/** Удаление строки реестра: пересчитывает задачи с ВПР и ссылками на удалённую строку. */
@Injectable()
export class TaskFormulaRegistryDeletedHandler {
  static readonly eventType = REGISTRY_EVENTS.ROW_DELETED;
  constructor(private readonly runner: TaskFormulaRegistryRunner) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = registryRowDeletedEventPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    await AutomationContext.runWithEventVia(event.payload, () =>
      this.runner.run(parsed.data.registryId, parsed.data.rowId, true, event.actorId ?? null),
    );
  }
}

/** Смена прав доступа или архивация реестра: очищает материализованные формулы задач. */
@Injectable()
export class TaskFormulaRegistryMetaHandler {
  static readonly eventTypes = [REGISTRY_EVENTS.UPDATED, REGISTRY_EVENTS.ARCHIVED] as const;
  constructor(private readonly runner: TaskFormulaRegistryRunner) {}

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

/** Перевод типа задач в ограниченный доступ: пересчитывает зависимые формулы задач. */
@Injectable()
export class TaskFormulaTypeVisibilityHandler {
  static readonly eventType = WORKFLOW_EVENTS.TYPE_UPDATED;
  constructor(private readonly runner: TaskFormulaRegistryRunner) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const fields = Array.isArray(event.payload.fields) ? event.payload.fields : [];
    const visChanged = fields.some(
      (f) => f === 'config.taskVisibility' || f === 'config.access' || f === 'taskVisibility',
    );
    if (!visChanged) return;
    await this.runner.enqueueOrRun(event);
  }
}
