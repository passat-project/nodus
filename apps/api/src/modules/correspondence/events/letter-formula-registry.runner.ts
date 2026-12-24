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
import { LetterFormulaService } from '../letters/letter-formula.service.js';
import { LetterFormulaRecalcQueue } from './letter-formula-recalc.queue.js';
import {
  materializeLetterTypes,
  materializeLettersBySourceRef,
  recalcLetterFormulaCellsInProject,
  recalcLetterHostsBatched,
  resolveSourceRefFieldIds,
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
    @Optional() @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields?: CustomFieldRegistry,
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
      if (event.type === REGISTRY_EVENTS.ROW_CREATED) {
        const parsed = registryRowCreatedEventPayloadSchema.safeParse(event.payload);
        if (parsed.success) {
          await this.run(parsed.data.registryId, parsed.data.rowId, false, actorId);
        }
        return;
      }
      if (event.type === REGISTRY_EVENTS.ROW_UPDATED) {
        const parsed = registryRowUpdatedEventPayloadSchema.safeParse(event.payload);
        if (parsed.success) {
          await this.run(parsed.data.registryId, parsed.data.rowId, true, actorId);
        }
        return;
      }
      if (event.type === REGISTRY_EVENTS.ROW_DELETED) {
        const parsed = registryRowDeletedEventPayloadSchema.safeParse(event.payload);
        if (parsed.success) {
          await this.run(parsed.data.registryId, parsed.data.rowId, true, actorId);
        }
        return;
      }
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
    if (hosts.length > 0) {
      this.logger.debug(
        { registryId, rowId, count: hosts.length },
        'Пересчёт формул писем после изменения строки реестра',
      );
      await this.recalcHostList(hosts, actorId);
    }
    // Рематериализация `default_formula` писем, завязанных на этот реестр или ссылку на строку.
    if (this.cells.bindingTargetsForChange) {
      const lookupTargets = await this.cells.bindingTargetsForChange({
        targetKind: 'process_type',
        registryId,
      });
      await materializeLetterTypes(
        this.txRunner,
        this.formulas,
        lookupTargets.map((t) => t.targetId),
        actorId,
      );
      if (includeRowRefs) {
        const refFieldIds = await resolveSourceRefFieldIds(this.customFields, 'registry_row');
        if (refFieldIds.length > 0) {
          const refTargets = await this.cells.bindingTargetsForChange({
            targetKind: 'process_type',
            sourceKind: 'ref',
          });
          await materializeLettersBySourceRef(
            this.txRunner,
            this.formulas,
            refTargets.map((t) => t.targetId),
            'registry_row',
            rowId,
            actorId,
            refFieldIds,
          );
        }
      }
    }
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
    const refFieldIds = await resolveSourceRefFieldIds(this.customFields, sourceKind);
    await materializeLettersBySourceRef(
      this.txRunner,
      this.formulas,
      typeIds,
      sourceKind,
      sourceId,
      actorId,
      refFieldIds,
    );
  }

  private async recalcHostList(hosts: readonly string[], actorId: string | null): Promise<void> {
    await recalcLetterHostsBatched(this.txRunner, this.formulas, hosts, actorId, 1);
  }
}
