import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import {
  TASK_EVENTS,
  taskCreatedPayloadSchema,
  taskDeletedPayloadSchema,
  taskEventBaseSchema,
  type DomainEvent,
} from '@nodus/contracts';

import { AutomationContext } from '../../../core/automation/automation-context.js';
import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import { TaskFormulaService } from '../tasks/task-formula.service.js';
import { TaskFormulaRegistryRunner } from './formula-registry-source.handler.js';
import { taskHosts } from './formula-source.helpers.js';
import { TaskFormulaRecalcQueue } from './task-formula-recalc.queue.js';
import {
  recalcTaskHostsBatched,
  runTaskFormulaRead,
  runTaskFormulaTx,
} from './task-formula-registry.helpers.js';

/** Собирает ID хостов-задач по зависимостям родителя (`subtasks:task:*`) и папки (`nodetasks:node:*`). */
async function collectParentAndNodeHosts(
  cells: FormulaCells,
  tx: TransactionClient,
  parentId: string | null | undefined,
  nodeId: string | null | undefined,
): Promise<string[]> {
  const hosts: string[] = [];
  if (typeof parentId === 'string') {
    const refs = await cells.dependentCellsByDepKey(`subtasks:task:${parentId}`, tx);
    hosts.push(
      ...taskHosts(refs.filter((cell) => cell.hostKind === 'task' && cell.hostId === parentId)),
    );
  }
  if (typeof nodeId === 'string') {
    const refs = await cells.dependentCellsByDepKey(`nodetasks:node:${nodeId}`, tx);
    hosts.push(...taskHosts(refs));
  }
  return hosts;
}

/**
 * Пересчёт формул задач по событиям их собственного жизненного цикла (#632,
 * Р4/Р8, W3-27), кроме `task.updated` (он у `TaskFormulaRecalcHandler`):
 * тяжёлые волны ставятся в `TaskFormulaRecalcQueue` (с синхронным fallback
 * `processEvent` в тестах), зависимости читаются через `txRunner.read`,
 * пересчёт — пачками по 25 в `runRetryable`-транзакциях.
 */
@Injectable()
export class TaskRelationFormulaHandler {
  static readonly eventType = TASK_EVENTS.RELATION_CHANGED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: TaskFormulaService,
    private readonly logger: PinoLogger,
    @Optional() private readonly queue?: TaskFormulaRecalcQueue,
  ) {
    this.logger.setContext(TaskRelationFormulaHandler.name);
  }

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!taskEventBaseSchema.safeParse(event.payload).success) return;
    if (this.queue?.isReady()) {
      await this.queue.enqueue(event);
      return;
    }
    await this.processEvent(event);
  }

  /** Исполнение пересчёта после смены связей (в BullMQ-воркере или синхронно). */
  async processEvent(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = taskEventBaseSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const { taskId } = parsed.data;
    this.logger.debug({ taskId }, 'Пересчёт формул задачи после смены связей');
    await AutomationContext.runWithEventVia(event.payload, () =>
      runTaskFormulaTx(this.txRunner, (tx) =>
        this.formulas.recalcCells(tx, event.actorId ?? null, taskId, [], 1),
      ),
    );
  }
}

/** Новая подзадача: агрегаты родителя (`subtasks:task:*`) и папки (`nodetasks:node:*`) пересчитываются. */
@Injectable()
export class TaskCreatedFormulaSourceHandler {
  static readonly eventType = TASK_EVENTS.CREATED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: TaskFormulaService,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
    @Optional() private readonly queue?: TaskFormulaRecalcQueue,
  ) {
    this.logger.setContext(TaskCreatedFormulaSourceHandler.name);
  }

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!taskCreatedPayloadSchema.safeParse(event.payload).success) return;
    if (this.queue?.isReady()) {
      await this.queue.enqueue(event);
      return;
    }
    await this.processEvent(event);
  }

  /** Исполнение пересчёта после создания задачи (в BullMQ-воркере или синхронно). */
  async processEvent(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = taskCreatedPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const { taskId, parentId, nodeId } = parsed.data;
    if (!parentId && !nodeId) return;
    this.logger.debug({ taskId, parentId, nodeId }, 'Пересчёт формул после создания задачи');
    await AutomationContext.runWithEventVia(event.payload, async () => {
      const hosts = await runTaskFormulaRead(this.txRunner, (tx) =>
        collectParentAndNodeHosts(this.cells, tx, parentId, nodeId),
      );
      if (hosts.length > 0) {
        await recalcTaskHostsBatched(this.txRunner, this.formulas, hosts, event.actorId ?? null, 1);
      }
    });
  }
}

/** Удаление задачи: ячейки хоста убираются, агрегаты родителя и потребителей пересчитываются. */
@Injectable()
export class TaskDeletedFormulaSourceHandler {
  static readonly eventType = TASK_EVENTS.DELETED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: TaskFormulaService,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
    @Optional() private readonly queue?: TaskFormulaRecalcQueue,
  ) {
    this.logger.setContext(TaskDeletedFormulaSourceHandler.name);
  }

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!taskDeletedPayloadSchema.safeParse(event.payload).success) return;
    if (this.queue?.isReady()) {
      await this.queue.enqueue(event);
      return;
    }
    await this.processEvent(event);
  }

  /** Исполнение пересчёта после удаления задачи (в BullMQ-воркере или синхронно). */
  async processEvent(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = taskDeletedPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const { taskId, parentId, nodeId } = parsed.data;
    this.logger.debug({ taskId, parentId, nodeId }, 'Формулы после удаления задачи');
    await AutomationContext.runWithEventVia(event.payload, async () => {
      await runTaskFormulaTx(this.txRunner, (tx) => this.cells.cleanupHost(tx, 'task', taskId));
      const hosts = await runTaskFormulaRead(this.txRunner, async (tx) => {
        const refs = [
          ...(await this.cells.dependentCellsByDepPrefix(`v:task:${taskId}:`, tx)),
          ...(await this.cells.dependentCellsByDepKey(`system:task:${taskId}`, tx)),
          ...(await this.cells.dependentCellsByDepKey(`parent:task:${taskId}`, tx)),
        ];
        const extra = await collectParentAndNodeHosts(this.cells, tx, parentId, nodeId);
        return [...taskHosts(refs).filter((hostId) => hostId !== taskId), ...extra];
      });
      if (hosts.length > 0) {
        await recalcTaskHostsBatched(this.txRunner, this.formulas, hosts, event.actorId ?? null, 1);
      }
    });
  }
}

/**
 * Системные поля задачи, меняющиеся НЕ через `task.updated` (стадия,
 * ответственный): свои ячейки задачи и формулы-потребители её системных
 * полей (`system:task:*`) пересчитываются (Р4).
 */
@Injectable()
class TaskSystemFieldRunner {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: TaskFormulaService,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
    @Optional() private readonly queue?: TaskFormulaRecalcQueue,
  ) {
    this.logger.setContext(TaskSystemFieldRunner.name);
  }

  async run(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (typeof event.payload.taskId !== 'string') return;
    if (this.queue?.isReady()) {
      await this.queue.enqueue(event);
      return;
    }
    await this.processEvent(event);
  }

  /** Исполнение пересчёта по системным полям задачи (в BullMQ-воркере или синхронно). */
  async processEvent(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const taskId = event.payload.taskId;
    if (typeof taskId !== 'string') return;
    const actorId = event.actorId ?? null;
    await AutomationContext.runWithEventVia(event.payload, async () => {
      await runTaskFormulaTx(this.txRunner, (tx) =>
        this.formulas.recalcCells(tx, actorId, taskId, [], 1),
      );
      const hosts = await runTaskFormulaRead(this.txRunner, async (tx) => {
        const refs = await this.cells.dependentCellsByDepKey(`system:task:${taskId}`, tx);
        return taskHosts(refs).filter((hostId) => hostId !== taskId);
      });
      if (hosts.length > 0) {
        await recalcTaskHostsBatched(this.txRunner, this.formulas, hosts, actorId, 1);
      }
    });
  }
}

export { TaskSystemFieldRunner };

@Injectable()
export class TaskStageFormulaHandler {
  static readonly eventType = TASK_EVENTS.STAGE_CHANGED;
  constructor(private readonly runner: TaskSystemFieldRunner) {}
  handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    return this.runner.run(event);
  }
}

@Injectable()
export class TaskAssignedFormulaHandler {
  static readonly eventType = TASK_EVENTS.ASSIGNED;
  constructor(private readonly runner: TaskSystemFieldRunner) {}
  handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    return this.runner.run(event);
  }
}

/**
 * Смена типа задачи (`task.type_changed`): меняется место привязок и возможна
 * смена видимости типа (`restricted`). Пересчитываем свои ячейки, зависимые задачи
 * (`v:task:*`, `system:task:*`, `parent:task:*`, агрегаты родителя/папки) и
 * рематериализуем `default_formula` дочерних и ссылающихся задач в BullMQ.
 */
@Injectable()
export class TaskTypeFormulaHandler {
  static readonly eventType = TASK_EVENTS.TYPE_CHANGED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: TaskFormulaService,
    @Optional() @Inject(FORMULA_CELLS) private readonly cells?: FormulaCells,
    @Optional() private readonly registryRunner?: TaskFormulaRegistryRunner,
    @Optional() private readonly queue?: TaskFormulaRecalcQueue,
  ) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!taskEventBaseSchema.safeParse(event.payload).success) return;
    if (this.queue?.isReady()) {
      await this.queue.enqueue(event);
      return;
    }
    await this.processEvent(event);
  }

  /** Исполнение пересчёта после смены типа задачи (в BullMQ-воркере или синхронно). */
  async processEvent(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = taskEventBaseSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const { taskId } = parsed.data;
    const parentId = typeof event.payload.parentId === 'string' ? event.payload.parentId : null;
    const nodeId = typeof event.payload.nodeId === 'string' ? event.payload.nodeId : null;
    const actorId = event.actorId ?? null;
    await AutomationContext.runWithEventVia(event.payload, async () => {
      await runTaskFormulaTx(this.txRunner, (tx) =>
        this.formulas.recalcCells(tx, actorId, taskId, [], 1),
      );
      if (!this.cells) return;
      const cells = this.cells;
      const hosts = await runTaskFormulaRead(this.txRunner, async (tx) => {
        const refs = [
          ...(await cells.dependentCellsByDepPrefix(`v:task:${taskId}:`, tx)),
          ...(await cells.dependentCellsByDepKey(`system:task:${taskId}`, tx)),
          ...(await cells.dependentCellsByDepKey(`parent:task:${taskId}`, tx)),
        ];
        const extra = await collectParentAndNodeHosts(cells, tx, parentId, nodeId);
        return [...taskHosts(refs), ...extra].filter((hostId) => hostId !== taskId);
      });
      if (hosts.length > 0) {
        await recalcTaskHostsBatched(this.txRunner, this.formulas, hosts, actorId, 1);
      }
    });
    if (typeof this.registryRunner?.processQueuedEvent === 'function') {
      await this.registryRunner.processQueuedEvent(event);
    } else {
      await this.registryRunner?.enqueueOrRun(event);
    }
  }
}
