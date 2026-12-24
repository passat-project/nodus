import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import {
  PROJECT_EVENTS,
  TASK_EVENTS,
  projectNodeUpdatedPayloadSchema,
  projectUpdatedPayloadSchema,
  taskUpdatedPayloadSchema,
  type DomainEvent,
} from '@nodus/contracts';

import { AutomationContext } from '../../../core/automation/automation-context.js';
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import { LetterFormulaService } from '../letters/letter-formula.service.js';
import { LetterFormulaRecalcQueue } from './letter-formula-recalc.queue.js';
import { LetterFormulaRegistryRunner } from './letter-formula-registry.handler.js';
import {
  changedFormulaFieldIds as changedFieldIds,
  letterHostsBySystem,
  letterHostsByValues as letterHosts,
  materializeForRefSource,
  materializeLettersBySourceRef,
  recalcLetterHostsBatched,
  resolveSourceRefFieldIds,
  runLetterFormulaRead,
  sourceFormulaNumbers as sourceNumbers,
} from './letter-formula-registry.helpers.js';

/**
 * Пересчёт формул ПИСЕМ по событиям-источникам (#632, Р4/Р8): письмо читает
 * запись по атрибуту-ссылке (`ref_field` — задача, проект, папка), значения
 * меняются в чужих модулях — их владельцы пишут свои хосты (I3), а письма
 * пересчитывает этот обработчик. Глубина волны — от ячейки-источника
 * (аккумулятор recalc_depth, Р8): сброс в 1 зациклил бы каскад между модулями.
 */
@Injectable()
export class LetterFormulaTaskSourceHandler {
  static readonly eventType = TASK_EVENTS.UPDATED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: LetterFormulaService,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
    @Optional() private readonly registryRunner?: LetterFormulaRegistryRunner,
    @Optional() private readonly queue?: LetterFormulaRecalcQueue,
    @Optional() @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields?: CustomFieldRegistry,
  ) {
    this.logger.setContext(LetterFormulaTaskSourceHandler.name);
  }

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!taskUpdatedPayloadSchema.safeParse(event.payload).success) return;
    if (this.queue?.isReady()) {
      await this.queue.enqueue(event);
      return;
    }
    await this.processEvent(event);
  }

  /** Исполнение пересчёта (в BullMQ-воркере или синхронно в тестах). */
  async processEvent(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = taskUpdatedPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const { taskId, customFieldChanges: changes = [] } = parsed.data;
    const projectMoved =
      parsed.data.projectId !== undefined &&
      parsed.data.previousProjectId !== undefined &&
      parsed.data.projectId !== parsed.data.previousProjectId;
    const confidentialityChanged = parsed.data.fields.includes('confidential');
    const visibilityChanged = projectMoved || confidentialityChanged;
    // При смене видимости/проекта задачи пересчёт `v:task:*`/`system:task:*` и `default_formula`
    // выполняет `LetterFormulaRegistryRunner` пачками по 25 в BullMQ без синхронного дубля.
    const deferVisibilityToRunner = visibilityChanged && Boolean(this.registryRunner);
    if (!deferVisibilityToRunner || changes.length > 0) {
      await AutomationContext.runWithEventVia(event.payload, async () => {
        const { hosts, depth } = await runLetterFormulaRead(this.txRunner, async (tx) => {
          const src =
            changes.length > 0
              ? await sourceNumbers(
                  this.cells,
                  'task',
                  taskId,
                  changes.map((change) => change.fieldId),
                  tx,
                )
              : { numbers: [], depth: 0 };
          const list = [
            ...new Set([
              ...(deferVisibilityToRunner
                ? []
                : await letterHostsBySystem(this.cells, 'task', taskId, tx)),
              ...(await letterHosts(this.cells, 'task', taskId, src.numbers, tx)),
              ...(visibilityChanged && !deferVisibilityToRunner
                ? (await this.cells.dependentCellsByDepPrefix(`v:task:${taskId}:`, tx))
                    .filter((cell) => cell.hostKind === 'letter')
                    .map((cell) => cell.hostId)
                : []),
            ]),
          ].sort();
          return { hosts: list, depth: src.depth };
        });
        if (hosts.length > 0) {
          this.logger.debug(
            { taskId, hosts: hosts.length },
            'Пересчёт формул писем по значениям задачи',
          );
          await recalcLetterHostsBatched(
            this.txRunner,
            this.formulas,
            hosts,
            event.actorId ?? null,
            depth + 1,
          );
        }
        // Рематериализуем `default_formula` писем со ссылкой на задачу (GIN-индекс `@>`).
        if (!deferVisibilityToRunner) {
          await materializeForRefSource(
            {
              txRunner: this.txRunner,
              formulas: this.formulas,
              cells: this.cells,
              customFields: this.customFields,
            },
            'task',
            taskId,
            event.actorId ?? null,
          );
        }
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

/** Значения проекта сменились — формулы писем со ссылкой на проект. */
@Injectable()
export class LetterFormulaProjectSourceHandler {
  static readonly eventType = PROJECT_EVENTS.UPDATED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: LetterFormulaService,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
    @Optional() private readonly registryRunner?: LetterFormulaRegistryRunner,
    @Optional() private readonly queue?: LetterFormulaRecalcQueue,
    @Optional() @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields?: CustomFieldRegistry,
  ) {
    this.logger.setContext(LetterFormulaProjectSourceHandler.name);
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
    // Смена видимости проекта уходит в BullMQ (`LetterFormulaRegistryRunner`) пачками по 25,
    // чтобы не перегружать синхронную транзакцию `EventDispatcher`.
    if (!visibilityChanged || fieldIds.length > 0) {
      await AutomationContext.runWithEventVia(event.payload, async () => {
        const { hosts, depth } = await runLetterFormulaRead(this.txRunner, async (tx) => {
          const src =
            fieldIds.length > 0
              ? await sourceNumbers(this.cells, 'project', projectId, fieldIds, tx)
              : { numbers: [], depth: 0 };
          const list = [
            ...new Set([
              ...(visibilityChanged
                ? []
                : await letterHostsBySystem(this.cells, 'project', projectId, tx)),
              ...(await letterHosts(this.cells, 'project', projectId, src.numbers, tx)),
            ]),
          ].sort();
          return { hosts: list, depth: src.depth };
        });
        if (hosts.length > 0) {
          this.logger.debug(
            { projectId, hosts: hosts.length },
            'Пересчёт формул писем по значениям проекта',
          );
          await recalcLetterHostsBatched(
            this.txRunner,
            this.formulas,
            hosts,
            event.actorId ?? null,
            depth + 1,
          );
        }
        // Рематериализуем `default_formula` писем, завязанных на проект или ссылку.
        if (!visibilityChanged && this.cells.bindingTargetsForChange) {
          const [refTargets, projTargets, refFieldIds] = await Promise.all([
            this.cells.bindingTargetsForChange({ targetKind: 'process_type', sourceKind: 'ref' }),
            this.cells.bindingTargetsForChange({
              targetKind: 'process_type',
              sourceKind: 'project',
            }),
            resolveSourceRefFieldIds(this.customFields, 'project'),
          ]);
          const typeIds = [...new Set([...refTargets, ...projTargets].map((t) => t.targetId))];
          await materializeLettersBySourceRef(
            this.txRunner,
            this.formulas,
            typeIds,
            'project',
            projectId,
            event.actorId ?? null,
            refFieldIds,
          );
        }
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

/** Значения папки сменились — формулы писем со ссылкой на папку. */
@Injectable()
export class LetterFormulaNodeSourceHandler {
  static readonly eventType = PROJECT_EVENTS.NODE_UPDATED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: LetterFormulaService,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
    @Optional() private readonly queue?: LetterFormulaRecalcQueue,
    @Optional() @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields?: CustomFieldRegistry,
  ) {
    this.logger.setContext(LetterFormulaNodeSourceHandler.name);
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
      const { hosts, depth } = await runLetterFormulaRead(this.txRunner, async (tx) => {
        const src =
          fieldIds.length > 0
            ? await sourceNumbers(this.cells, 'node', nodeId, fieldIds, tx)
            : { numbers: [], depth: 0 };
        const list = [
          ...new Set([
            ...(await letterHostsBySystem(this.cells, 'node', nodeId, tx)),
            ...(await letterHosts(this.cells, 'node', nodeId, src.numbers, tx)),
          ]),
        ].sort();
        return { hosts: list, depth: src.depth };
      });
      if (hosts.length > 0) {
        this.logger.debug(
          { projectId, nodeId, hosts: hosts.length },
          'Пересчёт формул писем по значениям папки',
        );
        await recalcLetterHostsBatched(
          this.txRunner,
          this.formulas,
          hosts,
          event.actorId ?? null,
          depth + 1,
        );
      }
      await materializeForRefSource(
        {
          txRunner: this.txRunner,
          formulas: this.formulas,
          cells: this.cells,
          customFields: this.customFields,
        },
        'node',
        nodeId,
        event.actorId ?? null,
      );
    });
  }
}

/** Смена типа задачи (`task.type_changed`): очистка материализованных формул писем при ограничении доступа. */
@Injectable()
export class LetterFormulaTaskTypeChangedHandler {
  static readonly eventType = TASK_EVENTS.TYPE_CHANGED;

  constructor(private readonly registryRunner: LetterFormulaRegistryRunner) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (typeof event.payload.taskId !== 'string') return;
    await this.registryRunner.enqueueOrRun(event);
  }
}
