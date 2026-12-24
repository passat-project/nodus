import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import {
  PROJECT_EVENTS,
  projectNodeCreatedPayloadSchema,
  projectNodeDeletedPayloadSchema,
  projectNodeMovedPayloadSchema,
  projectNodeUpdatedPayloadSchema,
  projectStageChangedPayloadSchema,
  projectUpdatedPayloadSchema,
  type DomainEvent,
} from '@nodus/contracts';

import { AutomationContext } from '../../../core/automation/automation-context.js';
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import { ProjectFormulaRecalcService } from '../project-formula-recalc.service.js';
import {
  changedFormulaFieldIds,
  isOnlyDependentOwnRecalc,
  numbersOfFormulaFields,
  recalcAfterNodeDeleted,
  recalcExternalProjectsBatched,
  recalcNodeSystemDependents,
  recalcProjectSystemDependentNodes,
} from './formula-recalc.helpers.js';
import { ProjectFormulaRegistryRunner } from './formula-registry-source.handler.js';

export { ProjectTypeFormulaHandler } from './project-type-formula.handler.js';
export { ProjectNodeKindFormulaHandler } from './project-node-kind-formula.handler.js';

/**
 * Пересчёт формул проекта по значениям (#632, Р4/Р8): `project.updated` несёт
 * изменённые ключи `cf.<id>` — пересчитываются ячейки проекта и формулы,
 * зависящие от его значений (`v:project:*`). Глубина волны — от ячейки-
 * источника (`recalc_depth`), ручная правка — 1; превышение лимита ставит
 * `cycle` и останавливает волну.
 */
@Injectable()
export class ProjectFormulaRecalcHandler {
  static readonly eventType = PROJECT_EVENTS.UPDATED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: ProjectFormulaRecalcService,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
    @Optional() private readonly registryRunner?: ProjectFormulaRegistryRunner,
  ) {
    this.logger.setContext(ProjectFormulaRecalcHandler.name);
  }

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = projectUpdatedPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const fieldIds = changedFormulaFieldIds(parsed.data.fields);
    const { projectId } = parsed.data;
    const visibilityChanged = parsed.data.fields.includes('visibility');
    const payloadDepth = parsed.data.formulaDepth ?? 0;
    const onlyDependentOwn = isOnlyDependentOwnRecalc(parsed.data.fields, parsed.data.formulaWrite);
    await AutomationContext.runWithEventVia(event.payload, () =>
      this.txRunner.run(async (tx) => {
        const { numbers, depth: cellDepth } =
          fieldIds.length > 0
            ? await numbersOfFormulaFields(this.cells, 'project', projectId, fieldIds, tx)
            : { numbers: [], depth: 0 };
        const depth = Math.max(cellDepth, payloadDepth);
        this.logger.debug({ projectId, numbers, depth }, 'Пересчёт формул проекта');
        // При изменении только кастомных атрибутов или формульной записи пересчитываем
        // только зависимые ячейки, чтобы независимые формулы хоста не копили ложную глубину.
        await this.formulas.recalcProjectCells(
          tx,
          event.actorId ?? null,
          projectId,
          numbers,
          depth + 1,
          ...(onlyDependentOwn ? [{ onlyDependentOwn: true }] : []),
        );
        if (!visibilityChanged && !onlyDependentOwn) {
          await recalcProjectSystemDependentNodes(
            this.cells,
            this.formulas,
            tx,
            event.actorId ?? null,
            projectId,
            depth + 1,
          );
        }
      }),
    );
    if (visibilityChanged) {
      await this.registryRunner?.enqueueOrRun(event);
    }
  }
}

/**
 * Пересчёт формул проекта и зависимых папок при смене статуса маршрута
 * (`project.stage_changed`, #856): системное поле `status` могло измениться.
 */
@Injectable()
export class ProjectStageChangedFormulaHandler {
  static readonly eventType = PROJECT_EVENTS.STAGE_CHANGED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: ProjectFormulaRecalcService,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(ProjectStageChangedFormulaHandler.name);
  }

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = projectStageChangedPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const { projectId } = parsed.data;
    await AutomationContext.runWithEventVia(event.payload, () =>
      this.txRunner.run(async (tx) => {
        this.logger.debug({ projectId }, 'Пересчёт формул проекта после смены статуса');
        await this.formulas.recalcProjectCells(tx, event.actorId ?? null, projectId, [], 1);
        await recalcProjectSystemDependentNodes(
          this.cells,
          this.formulas,
          tx,
          event.actorId ?? null,
          projectId,
          1,
        );
      }),
    );
  }
}

/** Пересчёт формул папки по значениям её атрибутов (`project.node_updated`). */
@Injectable()
export class ProjectNodeFormulaRecalcHandler {
  static readonly eventType = PROJECT_EVENTS.NODE_UPDATED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: ProjectFormulaRecalcService,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(ProjectNodeFormulaRecalcHandler.name);
  }

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = projectNodeUpdatedPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const fieldIds = changedFormulaFieldIds(parsed.data.fields);
    const { projectId, nodeId } = parsed.data;
    const payloadDepth = parsed.data.formulaDepth ?? 0;
    const onlyDependentOwn = isOnlyDependentOwnRecalc(parsed.data.fields, parsed.data.formulaWrite);
    await AutomationContext.runWithEventVia(event.payload, () =>
      this.txRunner
        .run(async (tx) => {
          const { numbers, depth: cellDepth } =
            fieldIds.length > 0
              ? await numbersOfFormulaFields(this.cells, 'node', nodeId, fieldIds, tx)
              : { numbers: [], depth: 0 };
          const depth = Math.max(cellDepth, payloadDepth);
          this.logger.debug({ projectId, nodeId, numbers, depth }, 'Пересчёт формул папки');
          const nextDepth = depth + 1;
          // При изменении только кастомных атрибутов или формульной записи пересчитываем
          // только зависимые ячейки, не увеличивая глубину независимых формул.
          await this.formulas.recalcNodeCells(
            tx,
            event.actorId ?? null,
            projectId,
            nodeId,
            numbers,
            nextDepth,
            ...(onlyDependentOwn ? [{ onlyDependentOwn: true }] : []),
          );
          if (!onlyDependentOwn) {
            const externalProjects = await recalcNodeSystemDependents(
              this.cells,
              this.formulas,
              tx,
              event.actorId ?? null,
              projectId,
              nodeId,
              nextDepth,
            );
            return { externalProjects, nextDepth };
          }
          return { externalProjects: [] as string[], nextDepth };
        })
        .then(async ({ externalProjects, nextDepth }) => {
          if (externalProjects.length === 0) return;
          await recalcExternalProjectsBatched(
            this.txRunner,
            this.formulas,
            event.actorId ?? null,
            externalProjects,
            nextDepth,
          );
        }),
    );
  }
}

/**
 * Перенос папки (`project.node_moved`): цепочка предков меняется у поддерева,
 * прежний и новый родитель получают другую выборку — пересчитываются ячейки
 * поддерева и обоих родителей (Р4/§6).
 */
@Injectable()
export class ProjectStructureFormulaRecalcHandler {
  static readonly eventType = PROJECT_EVENTS.NODE_MOVED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: ProjectFormulaRecalcService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(ProjectStructureFormulaRecalcHandler.name);
  }

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = projectNodeMovedPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const { projectId, nodeId, parentId, previousParentId } = parsed.data;
    const roots = [nodeId, parentId, previousParentId].filter(
      (id): id is string => id !== null && id !== undefined,
    );
    await AutomationContext.runWithEventVia(event.payload, () =>
      this.txRunner.run(async (tx) => {
        this.logger.debug({ projectId, nodeId, roots }, 'Пересчёт формул после переноса папки');
        await this.formulas.recalcStructure(tx, event.actorId ?? null, projectId, roots, 1);
      }),
    );
  }
}

/**
 * Создание папки (`project.node_created`): срез дерева изменился — формулы
 * с зависимостью `tree:project:<id>` пересчитываются (Р4).
 */
@Injectable()
export class ProjectNodeCreatedFormulaHandler {
  static readonly eventType = PROJECT_EVENTS.NODE_CREATED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: ProjectFormulaRecalcService,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(ProjectNodeCreatedFormulaHandler.name);
  }

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = projectNodeCreatedPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const { projectId } = parsed.data;
    await AutomationContext.runWithEventVia(event.payload, () =>
      this.txRunner.run(async (tx) => {
        const refs = await this.cells.dependentCellsByDepKey(`tree:project:${projectId}`, tx);
        const nodes = [
          ...new Set(refs.filter((cell) => cell.hostKind === 'node').map((cell) => cell.hostId)),
        ];
        if (nodes.length === 0) return;
        this.logger.debug({ projectId, nodes: nodes.length }, 'Формулы папок после создания');
        await this.formulas.recalcNodes(tx, event.actorId ?? null, projectId, nodes, 1);
      }),
    );
  }
}

/**
 * Удаление папки (`project.node_deleted`): ячейки удалённого хоста умирают
 * вместе с ним (Р4, «смерть связей»), формулы родителя и проекта
 * пересчитываются — выборки папки изменились.
 */
@Injectable()
export class ProjectNodeDeletedFormulaHandler {
  static readonly eventType = PROJECT_EVENTS.NODE_DELETED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: ProjectFormulaRecalcService,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(ProjectNodeDeletedFormulaHandler.name);
  }

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = projectNodeDeletedPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const { projectId, nodeId, parentId } = parsed.data;
    await AutomationContext.runWithEventVia(event.payload, () =>
      this.txRunner.run(async (tx) => {
        await recalcAfterNodeDeleted(
          this.cells,
          this.formulas,
          tx,
          event.actorId ?? null,
          projectId,
          nodeId,
          parentId,
        );
        this.logger.debug({ projectId, nodeId }, 'Формулы после удаления папки пересчитаны');
      }),
    );
  }
}
