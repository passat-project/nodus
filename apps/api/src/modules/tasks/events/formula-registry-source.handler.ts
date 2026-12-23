import { Inject, Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import {
  REGISTRY_EVENTS,
  registryRowCreatedEventPayloadSchema,
  registryRowDeletedEventPayloadSchema,
  registryRowUpdatedEventPayloadSchema,
  type DomainEvent,
} from '@nodus/contracts';

import { AutomationContext } from '../../../core/automation/automation-context.js';
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import { TaskFormulaService } from '../tasks/task-formula.service.js';
import { recalcTaskHosts, taskHosts } from './formula-source.helpers.js';

/** Партия массового пересчёта задач по событию реестра (#636). */
const HOST_BATCH = 100;

/**
 * Общий исполнитель пересчёта формул задач при изменении строк реестров (#636):
 * находит зависимые ячейки-задачи по `registry:<registryId>` (ВПР), `v:registry_row:<rowId>:`
 * и `system:registry_row:<rowId>` (ссылки) и пересчитывает их партиями. Пишет только задачи (I3).
 */
@Injectable()
export class TaskFormulaRegistryRunner {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: TaskFormulaService,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(TaskFormulaRegistryRunner.name);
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
    for (let i = 0; i < hosts.length; i += HOST_BATCH) {
      const batch = hosts.slice(i, i + HOST_BATCH);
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
