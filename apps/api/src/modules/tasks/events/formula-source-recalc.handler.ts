import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import {
  PROJECT_EVENTS,
  projectNodeDeletedPayloadSchema,
  projectNodeUpdatedPayloadSchema,
  projectUpdatedPayloadSchema,
  type DomainEvent,
} from '@nodus/contracts';

import { AutomationContext } from '../../../core/automation/automation-context.js';
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import { TaskFormulaService } from '../tasks/task-formula.service.js';
import { TaskFormulaRegistryRunner } from './formula-registry-source.handler.js';
import { changedFieldIds, sourceNumbers, taskHosts } from './formula-source.helpers.js';
import { TaskFormulaRecalcQueue } from './task-formula-recalc.queue.js';
import { recalcTaskHostsBatched, runTaskFormulaRead } from './task-formula-registry.helpers.js';

/**
 * Пересчёт формул ЗАДАЧ по событиям проектов (#632, Р4/Р8, W3-27): значения проекта
 * и папок — источники формул задачи (`v:project:*`, `v:node:*`), структура
 * дерева — выборки папок и системных полей (`tree:project:*`). Тяжёлые волны
 * уходят в `TaskFormulaRecalcQueue` (с синхронным fallback `processEvent` в тестах),
 * зависимости читаются через `txRunner.read`, пересчёт — пачками по 25 с `runRetryable`.
 */
@Injectable()
export class TaskFormulaProjectSourceHandler {
  static readonly eventType = PROJECT_EVENTS.UPDATED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: TaskFormulaService,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
    @Optional() private readonly registryRunner?: TaskFormulaRegistryRunner,
    @Optional() private readonly queue?: TaskFormulaRecalcQueue,
  ) {
    this.logger.setContext(TaskFormulaProjectSourceHandler.name);
  }

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!projectUpdatedPayloadSchema.safeParse(event.payload).success) return;
    if (this.queue?.isReady()) {
      await this.queue.enqueue(event);
      return;
    }
    await this.processEvent(event);
  }

  /** Исполнение пересчёта по проекту (в BullMQ-воркере или синхронно в тестах). */
  async processEvent(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = projectUpdatedPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const { projectId } = parsed.data;
    const fieldIds = changedFieldIds(parsed.data.fields);
    const visibilityChanged = parsed.data.fields.includes('visibility');
    // Смена видимости проекта делегируется `TaskFormulaRegistryRunner` батчами по 25.
    if (!visibilityChanged || fieldIds.length > 0) {
      await AutomationContext.runWithEventVia(event.payload, async () => {
        const { hosts, depth } = await runTaskFormulaRead(this.txRunner, async (tx) => {
          const systemRefs = visibilityChanged
            ? []
            : await this.cells.dependentCellsByDepKey(`system:project:${projectId}`, tx);
          const src =
            fieldIds.length > 0
              ? await sourceNumbers(this.cells, 'project', projectId, fieldIds, tx)
              : { numbers: [], depth: 0 };
          const valueRefs =
            src.numbers.length > 0
              ? await this.cells.dependentCellsByValues('project', projectId, src.numbers, tx)
              : [];
          return { hosts: taskHosts([...systemRefs, ...valueRefs]), depth: src.depth };
        });
        if (hosts.length === 0) return;
        this.logger.debug(
          { projectId, hosts: hosts.length },
          'Пересчёт формул задач по значениям проекта',
        );
        await recalcTaskHostsBatched(
          this.txRunner,
          this.formulas,
          hosts,
          event.actorId ?? null,
          depth + 1,
        );
      });
    }
    if (visibilityChanged) {
      if (typeof this.registryRunner?.processQueuedEvent === 'function') {
        await this.registryRunner.processQueuedEvent(event);
      } else {
        await this.registryRunner?.enqueueOrRun(event);
      }
    }
  }
}

/** `project.node_updated`: значения папки сменились — формулы её задач-потребителей. */
@Injectable()
export class TaskFormulaNodeSourceHandler {
  static readonly eventType = PROJECT_EVENTS.NODE_UPDATED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: TaskFormulaService,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
    @Optional() private readonly queue?: TaskFormulaRecalcQueue,
  ) {
    this.logger.setContext(TaskFormulaNodeSourceHandler.name);
  }

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!projectNodeUpdatedPayloadSchema.safeParse(event.payload).success) return;
    if (this.queue?.isReady()) {
      await this.queue.enqueue(event);
      return;
    }
    await this.processEvent(event);
  }

  /** Исполнение пересчёта по папке (в BullMQ-воркере или синхронно в тестах). */
  async processEvent(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = projectNodeUpdatedPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const { projectId, nodeId } = parsed.data;
    const fieldIds = changedFieldIds(parsed.data.fields);
    await AutomationContext.runWithEventVia(event.payload, async () => {
      const { hosts, depth } = await runTaskFormulaRead(this.txRunner, async (tx) => {
        const systemRefs = await this.cells.dependentCellsByDepKey(`system:node:${nodeId}`, tx);
        const src =
          fieldIds.length > 0
            ? await sourceNumbers(this.cells, 'node', nodeId, fieldIds, tx)
            : { numbers: [], depth: 0 };
        const valueRefs =
          src.numbers.length > 0
            ? await this.cells.dependentCellsByValues('node', nodeId, src.numbers, tx)
            : [];
        return { hosts: taskHosts([...systemRefs, ...valueRefs]), depth: src.depth };
      });
      if (hosts.length === 0) return;
      this.logger.debug(
        { projectId, nodeId, hosts: hosts.length },
        'Пересчёт формул задач по значениям папки',
      );
      await recalcTaskHostsBatched(
        this.txRunner,
        this.formulas,
        hosts,
        event.actorId ?? null,
        depth + 1,
      );
    });
  }
}

/**
 * Структура проекта сменилась (`project.node_created` / `node_moved` /
 * `node_deleted`): у задач-потребителей `tree:project:<id>` меняется выборка
 * папок и цепочка предков. Точный набор узлов не нужен — ключ дерева
 * покрывает поддерево и обоих родителей (Р4); глубина — 1.
 */
@Injectable()
class TaskFormulaTreeRunner {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: TaskFormulaService,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
    @Optional() private readonly queue?: TaskFormulaRecalcQueue,
  ) {
    this.logger.setContext(TaskFormulaTreeRunner.name);
  }

  async run(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (typeof event.payload.projectId !== 'string') return;
    if (this.queue?.isReady()) {
      await this.queue.enqueue(event);
      return;
    }
    await this.processEvent(event);
  }

  /** Исполнение пересчёта по структуре дерева (в BullMQ-воркере или синхронно). */
  async processEvent(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const projectId = event.payload.projectId;
    if (typeof projectId !== 'string') return;
    await AutomationContext.runWithEventVia(event.payload, async () => {
      const hosts = await runTaskFormulaRead(this.txRunner, async (tx) => {
        const refs = await this.cells.dependentCellsByDepKey(`tree:project:${projectId}`, tx);
        return taskHosts(refs);
      });
      if (hosts.length === 0) return;
      this.logger.debug(
        { projectId, hosts: hosts.length },
        'Пересчёт формул задач по структуре проекта',
      );
      await recalcTaskHostsBatched(this.txRunner, this.formulas, hosts, event.actorId ?? null, 1);
    });
  }
}

export { TaskFormulaTreeRunner };

@Injectable()
export class TaskFormulaTreeCreatedHandler {
  static readonly eventType = PROJECT_EVENTS.NODE_CREATED;
  constructor(private readonly runner: TaskFormulaTreeRunner) {}
  handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    return this.runner.run(event);
  }
}

@Injectable()
export class TaskFormulaTreeMovedHandler {
  static readonly eventType = PROJECT_EVENTS.NODE_MOVED;
  constructor(private readonly runner: TaskFormulaTreeRunner) {}
  handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    return this.runner.run(event);
  }
}

@Injectable()
export class TaskFormulaTreeDeletedHandler {
  static readonly eventType = PROJECT_EVENTS.NODE_DELETED;
  constructor(private readonly runner: TaskFormulaTreeRunner) {}
  handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    return this.runner.run(event);
  }
}

/**
 * Удаление папки-источника (`project.node_deleted`): формулы задач, читавшие
 * значения/системные поля папки по ссылке, получают `source_unavailable` —
 * пересчитываются, а не держат последнее значение (Р13).
 */
@Injectable()
export class TaskFormulaNodeDeletedSourceHandler {
  static readonly eventType = PROJECT_EVENTS.NODE_DELETED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: TaskFormulaService,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
    @Optional() private readonly queue?: TaskFormulaRecalcQueue,
  ) {
    this.logger.setContext(TaskFormulaNodeDeletedSourceHandler.name);
  }

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!projectNodeDeletedPayloadSchema.safeParse(event.payload).success) return;
    if (this.queue?.isReady()) {
      await this.queue.enqueue(event);
      return;
    }
    await this.processEvent(event);
  }

  /** Исполнение пересчёта после удаления папки (в BullMQ-воркере или синхронно). */
  async processEvent(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = projectNodeDeletedPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const { projectId, nodeId } = parsed.data;
    await AutomationContext.runWithEventVia(event.payload, async () => {
      const hosts = await runTaskFormulaRead(this.txRunner, async (tx) => {
        const refs = [
          ...(await this.cells.dependentCellsByDepPrefix(`v:node:${nodeId}:`, tx)),
          ...(await this.cells.dependentCellsByDepKey(`system:node:${nodeId}`, tx)),
        ];
        return taskHosts(refs);
      });
      if (hosts.length === 0) return;
      this.logger.debug(
        { projectId, nodeId, hosts: hosts.length },
        'Формулы задач после удаления папки',
      );
      await recalcTaskHostsBatched(this.txRunner, this.formulas, hosts, event.actorId ?? null, 1);
    });
  }
}
