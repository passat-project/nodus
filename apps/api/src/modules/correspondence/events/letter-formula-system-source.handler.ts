import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import {
  PROJECT_EVENTS,
  TASK_EVENTS,
  projectNodeDeletedPayloadSchema,
  taskDeletedPayloadSchema,
  taskEventBaseSchema,
  type DomainEvent,
} from '@nodus/contracts';

import { AutomationContext } from '../../../core/automation/automation-context.js';
import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import { LetterFormulaService } from '../letters/letter-formula.service.js';
import { LetterFormulaRecalcQueue } from './letter-formula-recalc.queue.js';
import {
  materializeLettersBySourceRef,
  recalcLetterHostsBatched,
  resolveSourceRefFieldIds,
  runLetterFormulaRead,
} from './letter-formula-registry.helpers.js';

/** Письма, зависящие от записи-источника: системные поля и значения по
 *  префиксу dep-ключа (удалённый источник не оставляет протухших ячеек). */
async function letterHostsOfSource(
  cells: FormulaCells,
  hostKind: 'task' | 'project' | 'node',
  hostId: string,
  tx: TransactionClient,
  prefixValues = false,
): Promise<string[]> {
  const refs = [
    ...(await cells.dependentCellsByDepKey(`system:${hostKind}:${hostId}`, tx)),
    ...(prefixValues ? await cells.dependentCellsByDepPrefix(`v:${hostKind}:${hostId}:`, tx) : []),
  ];
  return [
    ...new Set(refs.filter((cell) => cell.hostKind === 'letter').map((cell) => cell.hostId)),
  ].sort();
}

/** Смена стадии/ответственного задачи — системные поля источника меняются
 *  без `task.updated`: формулы писем со ссылкой на задачу пересчитываются. */
@Injectable()
export class LetterFormulaTaskSystemRunner {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: LetterFormulaService,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
    @Optional() private readonly queue?: LetterFormulaRecalcQueue,
    @Optional() @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields?: CustomFieldRegistry,
  ) {
    this.logger.setContext(LetterFormulaTaskSystemRunner.name);
  }

  async run(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!taskEventBaseSchema.safeParse(event.payload).success) return;
    if (this.queue?.isReady()) {
      await this.queue.enqueue(event);
      return;
    }
    await this.processEvent(event);
  }

  /** Исполнение пересчёта по системным полям задачи (в BullMQ-воркере или синхронно). */
  async processEvent(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = taskEventBaseSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const { taskId } = parsed.data;
    await AutomationContext.runWithEventVia(event.payload, async () => {
      const hosts = await runLetterFormulaRead(this.txRunner, (tx) =>
        letterHostsOfSource(this.cells, 'task', taskId, tx),
      );
      if (hosts.length > 0) {
        this.logger.debug(
          { taskId, hosts: hosts.length },
          'Пересчёт формул писем по системным полям',
        );
        await recalcLetterHostsBatched(this.txRunner, this.formulas, hosts, event.actorId ?? null);
      }
      if (this.cells.bindingTargetsForChange) {
        const refFieldIds = await resolveSourceRefFieldIds(this.customFields, 'task');
        if (refFieldIds.length > 0) {
          const targets = await this.cells.bindingTargetsForChange({
            targetKind: 'process_type',
            sourceKind: 'ref',
          });
          await materializeLettersBySourceRef(
            this.txRunner,
            this.formulas,
            targets.map((t) => t.targetId),
            'task',
            taskId,
            event.actorId ?? null,
            refFieldIds,
          );
        }
      }
    });
  }
}

@Injectable()
export class LetterFormulaStageSourceHandler {
  static readonly eventType = TASK_EVENTS.STAGE_CHANGED;
  constructor(private readonly runner: LetterFormulaTaskSystemRunner) {}
  handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    return this.runner.run(event);
  }
}

@Injectable()
export class LetterFormulaAssignedSourceHandler {
  static readonly eventType = TASK_EVENTS.ASSIGNED;
  constructor(private readonly runner: LetterFormulaTaskSystemRunner) {}
  handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    return this.runner.run(event);
  }
}

/** Удаление задачи-источника: ссылка письма стала недоступной — значение
 *  пересчитывается (`source_unavailable`/пусто), а не висит старым. */
@Injectable()
export class LetterFormulaDeletedSourceHandler {
  static readonly eventType = TASK_EVENTS.DELETED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: LetterFormulaService,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
    @Optional() private readonly queue?: LetterFormulaRecalcQueue,
    @Optional() @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields?: CustomFieldRegistry,
  ) {
    this.logger.setContext(LetterFormulaDeletedSourceHandler.name);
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
    const { taskId } = parsed.data;
    await AutomationContext.runWithEventVia(event.payload, async () => {
      const hosts = await runLetterFormulaRead(this.txRunner, (tx) =>
        letterHostsOfSource(this.cells, 'task', taskId, tx, true),
      );
      if (hosts.length > 0) {
        this.logger.debug(
          { taskId, hosts: hosts.length },
          'Пересчёт формул писем после удаления задачи',
        );
        await recalcLetterHostsBatched(this.txRunner, this.formulas, hosts, event.actorId ?? null);
      }
      if (this.cells.bindingTargetsForChange) {
        const refFieldIds = await resolveSourceRefFieldIds(this.customFields, 'task');
        if (refFieldIds.length > 0) {
          const targets = await this.cells.bindingTargetsForChange({
            targetKind: 'process_type',
            sourceKind: 'ref',
          });
          await materializeLettersBySourceRef(
            this.txRunner,
            this.formulas,
            targets.map((t) => t.targetId),
            'task',
            taskId,
            event.actorId ?? null,
            refFieldIds,
          );
        }
      }
    });
  }
}

/** Удаление папки-источника (`project.node_deleted`): ссылка письма стала
 *  недоступной — значение пересчитывается, а не висит старым. */
@Injectable()
export class LetterFormulaNodeDeletedSourceHandler {
  static readonly eventType = PROJECT_EVENTS.NODE_DELETED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: LetterFormulaService,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
    @Optional() private readonly queue?: LetterFormulaRecalcQueue,
    @Optional() @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields?: CustomFieldRegistry,
  ) {
    this.logger.setContext(LetterFormulaNodeDeletedSourceHandler.name);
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
    const { nodeId } = parsed.data;
    await AutomationContext.runWithEventVia(event.payload, async () => {
      const hosts = await runLetterFormulaRead(this.txRunner, (tx) =>
        letterHostsOfSource(this.cells, 'node', nodeId, tx, true),
      );
      if (hosts.length > 0) {
        this.logger.debug(
          { nodeId, hosts: hosts.length },
          'Пересчёт формул писем после удаления папки',
        );
        await recalcLetterHostsBatched(this.txRunner, this.formulas, hosts, event.actorId ?? null);
      }
      if (this.cells.bindingTargetsForChange) {
        const refFieldIds = await resolveSourceRefFieldIds(this.customFields, 'node');
        if (refFieldIds.length > 0) {
          const targets = await this.cells.bindingTargetsForChange({
            targetKind: 'process_type',
            sourceKind: 'ref',
          });
          await materializeLettersBySourceRef(
            this.txRunner,
            this.formulas,
            targets.map((t) => t.targetId),
            'node',
            nodeId,
            event.actorId ?? null,
            refFieldIds,
          );
        }
      }
    });
  }
}
