import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import {
  TASK_EVENTS,
  taskCreatedPayloadSchema,
  taskDeletedPayloadSchema,
  taskEventBaseSchema,
  taskUpdatedPayloadSchema,
  type DomainEvent,
} from '@nodus/contracts';

import { AutomationContext } from '../../../core/automation/automation-context.js';
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import { ProjectNodesRepository } from '../project-nodes.repository.js';
import { ProjectFormulaRecalcService } from '../project-formula-recalc.service.js';
import { ProjectFormulaRegistryRunner } from './formula-registry-source.handler.js';
import {
  addCellRefs,
  addHostDepth,
  recalcProjectHostRefs,
  recalcProjectsThenNodes,
} from './project-formula-registry.helpers.js';

/**
 * Пересчёт формул ПРОЕКТОВ и ПАПОК по событиям задач (#632, Р4/Р8): задачи —
 * источник формул через атрибут-ссылку (`v:task:*`) и состав выборок папки
 * (`nodetasks:node:*`). Ячейки находят по зависимостям, значение пишет
 * владелец хоста (I3) — сами задачи здесь не пересчитываются и не пишутся.
 * Глубина волны: событие значения несёт глубину ячейки-источника (Р8),
 * структурное (место задачи) — 1 (ручная правка).
 */
@Injectable()
export class TaskUpdatedProjectFormulaHandler {
  static readonly eventType = TASK_EVENTS.UPDATED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: ProjectFormulaRecalcService,
    private readonly nodes: ProjectNodesRepository,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
    @Optional() private readonly registryRunner?: ProjectFormulaRegistryRunner,
  ) {
    this.logger.setContext(TaskUpdatedProjectFormulaHandler.name);
  }

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = taskUpdatedPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const payload = parsed.data;
    const changes = payload.customFieldChanges ?? [];
    const moved = [payload.nodeId, payload.previousNodeId].filter(
      (id): id is string => typeof id === 'string',
    );
    const projectMoved =
      payload.projectId !== undefined &&
      payload.previousProjectId !== undefined &&
      payload.projectId !== payload.previousProjectId;
    const confidentialityChanged = payload.fields.includes('confidential');
    await AutomationContext.runWithEventVia(event.payload, () =>
      this.txRunner.run(async (tx) => {
        const actorId = event.actorId ?? null;
        const projectDepths = new Map<string, number>();
        const nodeDepths = new Map<string, number>();
        const systemRefs = await this.cells.dependentCellsByDepKey(
          `system:task:${payload.taskId}`,
          tx,
        );
        if (projectMoved || confidentialityChanged) {
          for (const pid of [payload.projectId, payload.previousProjectId]) {
            if (typeof pid === 'string') addHostDepth(projectDepths, pid, 1);
          }
          const visRefs = await this.cells.dependentCellsByDepPrefix(
            `v:task:${payload.taskId}:`,
            tx,
          );
          addCellRefs(projectDepths, nodeDepths, visRefs, 1);
        }
        for (const nodeId of moved) addHostDepth(nodeDepths, nodeId, 1);

        if (changes.length === 0) {
          addCellRefs(projectDepths, nodeDepths, systemRefs, 1);
        } else {
          const numbers: number[] = [];
          let depth = 0;
          for (const change of changes) {
            const number = await this.cells.numberByDefinitionId(change.fieldId, tx);
            if (number === null) continue;
            numbers.push(number);
            const cellDepth = await this.cells.depthOf('task', payload.taskId, change.fieldId, tx);
            if (cellDepth !== null) depth = Math.max(depth, cellDepth);
          }
          if (numbers.length > 0) {
            const valRefs = await this.cells.dependentCellsByValues(
              'task',
              payload.taskId,
              numbers,
              tx,
            );
            addCellRefs(projectDepths, nodeDepths, valRefs, depth + 1);
            addCellRefs(projectDepths, nodeDepths, systemRefs, depth + 1);
          } else {
            addCellRefs(projectDepths, nodeDepths, systemRefs, 1);
          }
        }
        // Единый детерминированный проход: сначала все проекты по id ASC, потом все папки.
        await recalcProjectsThenNodes(
          { formulas: this.formulas, nodes: this.nodes },
          tx,
          actorId,
          projectDepths,
          nodeDepths,
        );
      }),
    );
    if (projectMoved || confidentialityChanged) {
      await this.registryRunner?.enqueueOrRun(event);
    }
  }
}

/** Новая задача: состав выборки «задачи папки» вырос (`nodetasks:node:*`). */
@Injectable()
export class TaskCreatedProjectFormulaHandler {
  static readonly eventType = TASK_EVENTS.CREATED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: ProjectFormulaRecalcService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(TaskCreatedProjectFormulaHandler.name);
  }

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = taskCreatedPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const { taskId, projectId, nodeId } = parsed.data;
    if (!projectId) return;
    this.logger.debug({ taskId, projectId, nodeId }, 'Пересчёт формул после создания задачи');
    await AutomationContext.runWithEventVia(event.payload, () =>
      this.txRunner.run(async (tx) => {
        const actorId = event.actorId ?? null;
        if (nodeId) await this.formulas.recalcNodes(tx, actorId, projectId, [nodeId], 1);
        else await this.formulas.recalcProjectCells(tx, actorId, projectId, [], 1);
      }),
    );
  }
}

/**
 * Удаление задачи: выборки папки и проекта похудели — формулы пересчитываются.
 * Задача была источником и через ссылку (`v:task:<id>:*`) и через системные
 * поля (`system:task:<id>`): хосты-потребители получают `source_unavailable`,
 * а не держат последнее значение (Р13), — как у удалённой папки.
 */
@Injectable()
export class TaskDeletedProjectFormulaHandler {
  static readonly eventType = TASK_EVENTS.DELETED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: ProjectFormulaRecalcService,
    private readonly nodes: ProjectNodesRepository,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(TaskDeletedProjectFormulaHandler.name);
  }

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = taskDeletedPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const { taskId, projectId, nodeId } = parsed.data;
    if (!projectId) return;
    this.logger.debug({ taskId, projectId, nodeId }, 'Пересчёт формул после удаления задачи');
    await AutomationContext.runWithEventVia(event.payload, () =>
      this.txRunner.run(async (tx) => {
        const actorId = event.actorId ?? null;
        const projectDepths = new Map<string, number>();
        const nodeDepths = new Map<string, number>();
        const refs = [
          ...(await this.cells.dependentCellsByDepPrefix(`v:task:${taskId}:`, tx)),
          ...(await this.cells.dependentCellsByDepKey(`system:task:${taskId}`, tx)),
        ];
        addCellRefs(projectDepths, nodeDepths, refs, 1);
        addHostDepth(projectDepths, projectId, 1);
        if (nodeId) addHostDepth(nodeDepths, nodeId, 1);
        // Единый канонический порядок блокировок `projects (id ASC) → nodes`.
        await recalcProjectsThenNodes(
          { formulas: this.formulas, nodes: this.nodes },
          tx,
          actorId,
          projectDepths,
          nodeDepths,
        );
      }),
    );
  }
}

/**
 * Смена стадии/ответственного задачи (`task.stage_changed`/`task.assigned`):
 * `task.updated` при чистом переходе не эмитится, а системные поля задачи —
 * источник `ref_field` у формул проектов и папок (`system:task:<id>`).
 * Пересчитываются только свои хосты (I3).
 */
@Injectable()
class ProjectFormulaTaskSystemHandler {
  static readonly eventType = TASK_EVENTS.STAGE_CHANGED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: ProjectFormulaRecalcService,
    private readonly nodes: ProjectNodesRepository,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(ProjectFormulaTaskSystemHandler.name);
  }

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const taskId = event.payload.taskId;
    if (typeof taskId !== 'string') return;
    await AutomationContext.runWithEventVia(event.payload, () =>
      this.txRunner.run(async (tx) => {
        const refs = (await this.cells.dependentCellsByDepKey(`system:task:${taskId}`, tx)).filter(
          (cell) => cell.hostKind === 'project' || cell.hostKind === 'node',
        );
        await recalcProjectHostRefs(
          { formulas: this.formulas, nodes: this.nodes },
          tx,
          event.actorId ?? null,
          refs,
          1,
        );
      }),
    );
  }
}

export { ProjectFormulaTaskSystemHandler };

/**
 * Смена типа задачи (`task.type_changed`): задача могла перейти в тип с ограниченной
 * видимостью (`restricted`) — пересчитываем зависимые формулы проектов/папок и `default_formula`.
 */
@Injectable()
export class TaskTypeChangedProjectFormulaHandler {
  static readonly eventType = TASK_EVENTS.TYPE_CHANGED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: ProjectFormulaRecalcService,
    private readonly nodes: ProjectNodesRepository,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    @Optional() private readonly registryRunner?: ProjectFormulaRegistryRunner,
  ) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = taskEventBaseSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const { taskId } = parsed.data;
    const projectId = typeof event.payload.projectId === 'string' ? event.payload.projectId : null;
    const nodeId = typeof event.payload.nodeId === 'string' ? event.payload.nodeId : null;
    await AutomationContext.runWithEventVia(event.payload, () =>
      this.txRunner.run(async (tx) => {
        const actorId = event.actorId ?? null;
        const projectDepths = new Map<string, number>();
        const nodeDepths = new Map<string, number>();
        const refs = [
          ...(await this.cells.dependentCellsByDepPrefix(`v:task:${taskId}:`, tx)),
          ...(await this.cells.dependentCellsByDepKey(`system:task:${taskId}`, tx)),
        ];
        addCellRefs(projectDepths, nodeDepths, refs, 1);
        if (projectId) addHostDepth(projectDepths, projectId, 1);
        if (nodeId) addHostDepth(nodeDepths, nodeId, 1);
        await recalcProjectsThenNodes(
          { formulas: this.formulas, nodes: this.nodes },
          tx,
          actorId,
          projectDepths,
          nodeDepths,
        );
      }),
    );
    await this.registryRunner?.enqueueOrRun(event);
  }
}
