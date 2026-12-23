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
import { LetterFormulaService } from '../letters/letter-formula.service.js';

/** Партия массового пересчёта писем по событию реестра (#636). */
const HOST_BATCH = 100;

/**
 * Общий исполнитель пересчёта формул писем при изменении строк реестров (#636):
 * находит зависимые письма по `registry:<registryId>` (ВПР), `v:registry_row:<rowId>:`
 * и `system:registry_row:<rowId>` (ссылки) и пересчитывает их партиями (I3).
 */
@Injectable()
export class LetterFormulaRegistryRunner {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: LetterFormulaService,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(LetterFormulaRegistryRunner.name);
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
    const hosts = [...new Set(refs.filter((c) => c.hostKind === 'letter').map((c) => c.hostId))];
    if (hosts.length === 0) return;
    this.logger.debug(
      { registryId, rowId, count: hosts.length },
      'Пересчёт формул писем после изменения строки реестра',
    );
    for (let i = 0; i < hosts.length; i += HOST_BATCH) {
      const batch = hosts.slice(i, i + HOST_BATCH);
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
