import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import {
  CUSTOM_FIELD_EVENTS,
  customFieldDefinitionChangedPayloadSchema,
  type DomainEvent,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import { ProjectNodesRepository } from '../project-nodes.repository.js';
import { ProjectFormulaRecalcService } from '../project-formula-recalc.service.js';
import { ProjectFormulaRecalcQueue } from './project-formula-recalc.queue.js';
import {
  PROJECT_FORMULA_HOST_BATCH,
  materializeNodesByKinds,
  materializeProjectsByTypes,
  recalcProjectsThenNodes,
} from './project-formula-registry.helpers.js';

/**
 * Пересчёт формул проектов и папок по событиям реестра (#632, Р13):
 * - смена глобального значения (`fields` содержит `companyValue`) —
 *   массовый пересчёт ячеек с зависимостью `company:<n>`;
 * - удаление атрибута — ячейки, ссылавшиеся на номер (`attr_number = N`),
 *   получают `attribute_deleted` от резолвера движка.
 * Тяжёлые волны выносятся в BullMQ (`ProjectFormulaRecalcQueue`), батчи ≤20 с сортировкой ID.
 */
@Injectable()
export class ProjectFormulaDefinitionHandler {
  static readonly eventType = CUSTOM_FIELD_EVENTS.DEFINITION_CHANGED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: ProjectFormulaRecalcService,
    private readonly nodes: ProjectNodesRepository,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
    @Optional() private readonly queue?: ProjectFormulaRecalcQueue,
  ) {
    this.logger.setContext(ProjectFormulaDefinitionHandler.name);
  }

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = customFieldDefinitionChangedPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const payload = parsed.data;
    const defaultFormulaChanged = payload.fields?.includes('defaultFormula') === true;
    const companyChanged = payload.fields?.includes('companyValue') === true;
    const bindingsChanged = payload.fields?.includes('bindings') === true;
    const deleted = payload.change === 'deleted';
    if (!defaultFormulaChanged && !companyChanged && !bindingsChanged && !deleted) return;
    if (this.queue?.isReady()) {
      await this.queue.enqueue(event);
      return;
    }
    await this.processEvent(event);
  }

  /** Исполнение массового пересчёта (из BullMQ-воркера или inline в тестах). */
  async processEvent(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = customFieldDefinitionChangedPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const payload = parsed.data;
    const defaultFormulaChanged = payload.fields?.includes('defaultFormula') === true;
    const companyChanged = payload.fields?.includes('companyValue') === true;
    const bindingsChanged = payload.fields?.includes('bindings') === true;
    const deleted = payload.change === 'deleted';
    if (!defaultFormulaChanged && !companyChanged && !bindingsChanged && !deleted) return;

    const attrNumber =
      companyChanged || deleted
        ? (payload.number ?? (await this.cells.numberByDefinitionId(payload.definitionId)))
        : null;

    // BIZ-08: пересчёт и материализация формул привязки проектов (`project_type`) и папок (`node_kind`) батчами ≤20.
    if (this.cells.bindingTargetsForChange) {
      const queryBase = {
        ...(defaultFormulaChanged || bindingsChanged ? { definitionId: payload.definitionId } : {}),
        ...(attrNumber !== null ? { attrNumber } : {}),
      };
      const [projectTargets, nodeTargets] = await Promise.all([
        this.cells.bindingTargetsForChange({ targetKind: 'project_type', ...queryBase }),
        this.cells.bindingTargetsForChange({ targetKind: 'node_kind', ...queryBase }),
      ]);
      if (projectTargets.length > 0) {
        await materializeProjectsByTypes(
          this.txRunner,
          this.formulas,
          projectTargets.map((t) => t.targetId),
          event.actorId ?? null,
        );
      }
      if (nodeTargets.length > 0) {
        await materializeNodesByKinds(
          this.txRunner,
          this.formulas,
          nodeTargets.map((t) => t.targetId),
          event.actorId ?? null,
        );
      }
    }
    if (defaultFormulaChanged && !companyChanged && !bindingsChanged && !deleted) return;

    // Привязки сменились: все свои ячейки атрибута пересчитываются в каноническом порядке локов.
    if (bindingsChanged && !deleted && !companyChanged) {
      const own = (await this.cells.dependentCellsByField(payload.definitionId)).filter(
        (cell) => cell.hostKind === 'project' || cell.hostKind === 'node',
      );
      await this.recalcHostCellsInBatches(own, [], event.actorId ?? null);
      return;
    }
    // Удаление: строки определения уже нет — номер едет в payload (#632).
    if (attrNumber === null) return;
    const cells = (await this.cells.dependentCellsByAttrNumber(attrNumber)).filter(
      (cell) => cell.hostKind === 'project' || cell.hostKind === 'node',
    );
    if (cells.length === 0) return;
    this.logger.debug(
      { number: attrNumber, cells: cells.length },
      'Массовый пересчёт формул проектов и папок',
    );
    await this.recalcHostCellsInBatches(cells, [attrNumber], event.actorId ?? null);
  }

  /** Партионный пересчёт проектов и папок (≤20 хостов на tx) в каноническом порядке блокировок. */
  private async recalcHostCellsInBatches(
    cells: readonly { hostKind: string; hostId: string }[],
    numbers: readonly number[],
    actorId: string | null,
  ): Promise<void> {
    const projectIds = [
      ...new Set(cells.filter((c) => c.hostKind === 'project').map((c) => c.hostId)),
    ].sort();
    const nodeIds = [
      ...new Set(cells.filter((c) => c.hostKind === 'node').map((c) => c.hostId)),
    ].sort();

    for (let i = 0; i < projectIds.length; i += PROJECT_FORMULA_HOST_BATCH) {
      const batch = projectIds.slice(i, i + PROJECT_FORMULA_HOST_BATCH);
      await this.txRunner.run(async (tx) => {
        for (const projectId of batch) {
          await this.formulas.recalcProjectCells(tx, actorId, projectId, numbers, 1);
        }
      });
    }

    if (nodeIds.length === 0) return;
    if (numbers.length === 0) {
      for (let i = 0; i < nodeIds.length; i += PROJECT_FORMULA_HOST_BATCH) {
        const batch = nodeIds.slice(i, i + PROJECT_FORMULA_HOST_BATCH);
        const nodeDepths = new Map(batch.map((id) => [id, 1] as const));
        await this.txRunner.run((tx) =>
          recalcProjectsThenNodes(
            { formulas: this.formulas, nodes: this.nodes },
            tx,
            actorId,
            new Map(),
            nodeDepths,
          ),
        );
      }
      return;
    }

    const nodeRows = await this.nodes.listByIds(nodeIds);
    const sortedNodes = [...nodeRows].sort((a, b) => {
      const cmpProj = a.projectId.localeCompare(b.projectId);
      return cmpProj !== 0 ? cmpProj : a.id.localeCompare(b.id);
    });
    for (let i = 0; i < sortedNodes.length; i += PROJECT_FORMULA_HOST_BATCH) {
      const batch = sortedNodes.slice(i, i + PROJECT_FORMULA_HOST_BATCH);
      await this.txRunner.run(async (tx) => {
        for (const node of batch) {
          await this.formulas.recalcNodeCells(tx, actorId, node.projectId, node.id, numbers, 1);
        }
      });
    }
  }
}
