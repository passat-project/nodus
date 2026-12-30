import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { CALENDAR_EVENTS, type DomainEvent } from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import { ProjectFormulaRecalcService } from '../project-formula-recalc.service.js';
import { ProjectNodesRepository } from '../project-nodes.repository.js';
import { ProjectFormulaRecalcQueue } from './project-formula-recalc.queue.js';
import {
  PROJECT_FORMULA_HOST_BATCH,
  materializeNodesByKinds,
  materializeProjectsByTypes,
  recalcProjectsThenNodes,
} from './project-formula-registry.helpers.js';

/**
 * Фоновый пересчёт формул проектов и папок при обновлении производственного календаря (#2061):
 * пересчитывает только привязки (`project_type`/`node_kind`) и собственные ячейки с `ВЫХОДНОЙ(...)`.
 */
@Injectable()
export class ProjectWorkCalendarFormulaHandler {
  static readonly eventType = CALENDAR_EVENTS.WORK_CALENDAR_CHANGED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: ProjectFormulaRecalcService,
    private readonly nodes: ProjectNodesRepository,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
    @Optional() private readonly queue?: ProjectFormulaRecalcQueue,
  ) {
    this.logger.setContext(ProjectWorkCalendarFormulaHandler.name);
  }

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (this.queue?.isReady()) {
      await this.queue.enqueue(event);
      return;
    }
    await this.processEvent(event);
  }

  /** Партионно материализует привязки и пересчитывает собственные ячейки проектов/папок. */
  async processEvent(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const actorId = event.actorId ?? null;
    if (this.cells.bindingTargetsForChange) {
      const [projectTargets, nodeTargets] = await Promise.all([
        this.cells.bindingTargetsForChange({
          targetKind: 'project_type',
          sourceKind: 'work_calendar',
        }),
        this.cells.bindingTargetsForChange({
          targetKind: 'node_kind',
          sourceKind: 'work_calendar',
        }),
      ]);
      if (projectTargets.length > 0) {
        await materializeProjectsByTypes(
          this.txRunner,
          this.formulas,
          projectTargets.map((t) => t.targetId),
          actorId,
        );
      }
      if (nodeTargets.length > 0) {
        await materializeNodesByKinds(
          this.txRunner,
          this.formulas,
          nodeTargets.map((t) => t.targetId),
          actorId,
        );
      }
    }

    const ownCells = (await this.cells.dependentCellsByDepKey('work_calendar')).filter(
      (cell) => cell.hostKind === 'project' || cell.hostKind === 'node',
    );
    if (ownCells.length === 0) return;

    this.logger.debug(
      { cells: ownCells.length },
      'Пересчёт формул проектов и папок после обновления производственного календаря',
    );
    const runBatch =
      typeof this.txRunner.runRetryable === 'function'
        ? this.txRunner.runRetryable.bind(this.txRunner)
        : this.txRunner.run.bind(this.txRunner);
    const projectIds = [
      ...new Set(ownCells.filter((c) => c.hostKind === 'project').map((c) => c.hostId)),
    ].sort();
    for (let i = 0; i < projectIds.length; i += PROJECT_FORMULA_HOST_BATCH) {
      const batch = projectIds.slice(i, i + PROJECT_FORMULA_HOST_BATCH);
      await runBatch(async (tx) => {
        for (const projectId of batch) {
          await this.formulas.recalcProjectCells(tx, actorId, projectId, [], 1);
        }
      });
    }

    const nodeIds = [
      ...new Set(ownCells.filter((c) => c.hostKind === 'node').map((c) => c.hostId)),
    ].sort();
    for (let i = 0; i < nodeIds.length; i += PROJECT_FORMULA_HOST_BATCH) {
      const batch = nodeIds.slice(i, i + PROJECT_FORMULA_HOST_BATCH);
      const nodeDepths = new Map(batch.map((id) => [id, 1] as const));
      await runBatch((tx) =>
        recalcProjectsThenNodes(
          { formulas: this.formulas, nodes: this.nodes },
          tx,
          actorId,
          new Map(),
          nodeDepths,
        ),
      );
    }
  }
}
