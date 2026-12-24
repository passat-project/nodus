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
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import { ProjectFormulaRecalcService } from '../project-formula-recalc.service.js';
import { ProjectNodesRepository } from '../project-nodes.repository.js';
import { ProjectFormulaRecalcQueue } from './project-formula-recalc.queue.js';
import { recalcRegistryFormulaRefs } from './formula-registry-source.helpers.js';
import {
  materializeNodesByKinds,
  materializeProjectHostsByRef,
  materializeProjectsByTypes,
  recalcNodeFormulaCellsInProject,
} from './project-formula-registry.helpers.js';

/**
 * Общий исполнитель пересчёта формул проектов и папок по событиям реестров и смены
 * видимости задач (#636): пересчитывает `formula_cells` и рематериализует `default_formula`
 * в каноническом порядке `project → structure → node`; тяжёлые волны выносит в BullMQ.
 */
@Injectable()
export class ProjectFormulaRegistryRunner {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: ProjectFormulaRecalcService,
    private readonly nodes: ProjectNodesRepository,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
    @Optional() private readonly queue?: ProjectFormulaRecalcQueue,
  ) {
    this.logger.setContext(ProjectFormulaRegistryRunner.name);
  }

  /** Ставит тяжёлый пересчёт в BullMQ (при готовой очереди) или выполняет синхронно в тестах. */
  async enqueueOrRun(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (this.queue?.isReady()) {
      await this.queue.enqueue(event);
      return;
    }
    await this.processQueuedEvent(event);
  }

  /** Точка входа воркера `ProjectFormulaRecalcWorker` (и синхронного fallback). */
  async processQueuedEvent(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    await AutomationContext.runWithEventVia(event.payload, async () => {
      const actorId = event.actorId ?? null;
      if (event.type === REGISTRY_EVENTS.ROW_CREATED) {
        const parsed = registryRowCreatedEventPayloadSchema.safeParse(event.payload);
        if (parsed.success)
          await this.run(parsed.data.registryId, parsed.data.rowId, false, actorId);
        return;
      }
      if (event.type === REGISTRY_EVENTS.ROW_UPDATED) {
        const parsed = registryRowUpdatedEventPayloadSchema.safeParse(event.payload);
        if (parsed.success)
          await this.run(parsed.data.registryId, parsed.data.rowId, true, actorId);
        return;
      }
      if (event.type === REGISTRY_EVENTS.ROW_DELETED) {
        const parsed = registryRowDeletedEventPayloadSchema.safeParse(event.payload);
        if (parsed.success)
          await this.run(parsed.data.registryId, parsed.data.rowId, true, actorId);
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
      if (
        (event.type === TASK_EVENTS.UPDATED || event.type === TASK_EVENTS.TYPE_CHANGED) &&
        typeof event.payload.taskId === 'string'
      ) {
        await this.runForTaskVisibilityChange(event.payload.taskId, actorId);
        return;
      }
      if (event.type === PROJECT_EVENTS.UPDATED && typeof event.payload.projectId === 'string') {
        await this.runForProjectVisibilityChange(event.payload.projectId, actorId);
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
    await this.recalcRefs(refs, actorId);
  }

  /** Смена прав доступа или архивация реестра: очищает материализованные формулы проектов/папок. */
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
    await this.recalcRefs(refs, actorId);
    if (this.cells.bindingTargetsForChange) {
      const [projectTargets, nodeTargets] = await Promise.all([
        this.cells.bindingTargetsForChange({ targetKind: 'project_type', registryId }),
        this.cells.bindingTargetsForChange({ targetKind: 'node_kind', registryId }),
      ]);
      await materializeProjectsByTypes(
        this.txRunner,
        this.formulas,
        projectTargets.map((t) => t.targetId),
        actorId,
      );
      await materializeNodesByKinds(
        this.txRunner,
        this.formulas,
        nodeTargets.map((t) => t.targetId),
        actorId,
      );
    }
  }

  /** Перевод типа задач в ограниченный доступ: пересчитывает `formula_cells` и `default_formula`. */
  async runForTaskTypeVisibility(actorId: string | null): Promise<void> {
    const refs = [
      ...(await this.cells.dependentCellsByDepPrefix('v:task:')),
      ...(await this.cells.dependentCellsByDepPrefix('system:task:')),
      ...(await this.cells.dependentCellsByDepPrefix('nodetasks:')),
    ];
    await this.recalcRefs(refs, actorId);
    if (this.cells.bindingTargetsForChange) {
      const [projRef, nodeRef, nodeFolder] = await Promise.all([
        this.cells.bindingTargetsForChange({ targetKind: 'project_type', sourceKind: 'ref' }),
        this.cells.bindingTargetsForChange({ targetKind: 'node_kind', sourceKind: 'ref' }),
        this.cells.bindingTargetsForChange({ targetKind: 'node_kind', sourceKind: 'folder' }),
      ]);
      await materializeProjectsByTypes(
        this.txRunner,
        this.formulas,
        projRef.map((t) => t.targetId),
        actorId,
      );
      await materializeNodesByKinds(
        this.txRunner,
        this.formulas,
        [...new Set([...nodeRef, ...nodeFolder].map((t) => t.targetId))],
        actorId,
      );
    }
  }

  /** Рематериализует `default_formula` проектов/папок со ссылкой на скрытую/перенесённую задачу. */
  async runForTaskVisibilityChange(taskId: string, actorId: string | null): Promise<void> {
    if (!this.cells.bindingTargetsForChange) return;
    const [projRef, nodeRef] = await Promise.all([
      this.cells.bindingTargetsForChange({ targetKind: 'project_type', sourceKind: 'ref' }),
      this.cells.bindingTargetsForChange({ targetKind: 'node_kind', sourceKind: 'ref' }),
    ]);
    await materializeProjectHostsByRef(
      this.txRunner,
      this.formulas,
      projRef.map((t) => t.targetId),
      nodeRef.map((t) => t.targetId),
      taskId,
      actorId,
    );
  }

  /** Смена видимости проекта: пересчитывает `formula_cells` (вкл. папки с ВПР) и `default_formula`. */
  async runForProjectVisibilityChange(projectId: string, actorId: string | null): Promise<void> {
    const refs = [
      ...(await this.cells.dependentCellsByDepPrefix(`v:project:${projectId}:`)),
      ...(await this.cells.dependentCellsByDepKey(`system:project:${projectId}`)),
    ];
    await this.recalcRefs(refs, actorId);
    await recalcNodeFormulaCellsInProject(this.txRunner, this.formulas, projectId, actorId);
    if (!this.cells.bindingTargetsForChange) return;
    const [projRef, nodeRef, nodeProj, nodeVpr] = await Promise.all([
      this.cells.bindingTargetsForChange({ targetKind: 'project_type', sourceKind: 'ref' }),
      this.cells.bindingTargetsForChange({ targetKind: 'node_kind', sourceKind: 'ref' }),
      this.cells.bindingTargetsForChange({ targetKind: 'node_kind', sourceKind: 'project' }),
      this.cells.bindingTargetsForChange({
        targetKind: 'node_kind',
        sourceKind: 'registry_lookup',
      }),
    ]);
    await materializeProjectHostsByRef(
      this.txRunner,
      this.formulas,
      projRef.map((t) => t.targetId),
      [...new Set([...nodeRef, ...nodeProj, ...nodeVpr].map((t) => t.targetId))],
      projectId,
      actorId,
      true,
    );
  }

  private recalcRefs(
    refs: readonly { hostKind: string; hostId: string }[],
    actorId: string | null,
  ): Promise<void> {
    return recalcRegistryFormulaRefs(this.txRunner, this.formulas, this.nodes, refs, actorId);
  }
}

/** Новая строка реестра: пересчитывает проекты/папки с ВПР по этому реестру (через BullMQ). */
@Injectable()
export class ProjectFormulaRegistryCreatedHandler {
  static readonly eventType = REGISTRY_EVENTS.ROW_CREATED;
  constructor(private readonly runner: ProjectFormulaRegistryRunner) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = registryRowCreatedEventPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    await this.runner.enqueueOrRun(event);
  }
}

/** Изменение строки реестра: пересчитывает проекты/папки с ВПР и ссылками на эту строку (через BullMQ). */
@Injectable()
export class ProjectFormulaRegistryUpdatedHandler {
  static readonly eventType = REGISTRY_EVENTS.ROW_UPDATED;
  constructor(private readonly runner: ProjectFormulaRegistryRunner) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = registryRowUpdatedEventPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    await this.runner.enqueueOrRun(event);
  }
}

/** Удаление строки реестра: пересчитывает проекты/папки с ВПР и ссылками на удалённую строку (через BullMQ). */
@Injectable()
export class ProjectFormulaRegistryDeletedHandler {
  static readonly eventType = REGISTRY_EVENTS.ROW_DELETED;
  constructor(private readonly runner: ProjectFormulaRegistryRunner) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = registryRowDeletedEventPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    await this.runner.enqueueOrRun(event);
  }
}

/** Смена прав доступа или архивация реестра: очищает материализованные формулы проектов/папок. */
@Injectable()
export class ProjectFormulaRegistryMetaHandler {
  static readonly eventTypes = [REGISTRY_EVENTS.UPDATED, REGISTRY_EVENTS.ARCHIVED] as const;
  constructor(private readonly runner: ProjectFormulaRegistryRunner) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const registryId = event.payload.registryId;
    if (typeof registryId !== 'string') return;
    const fields = Array.isArray(event.payload.fields) ? event.payload.fields : [];
    const accessChanged =
      event.type === REGISTRY_EVENTS.ARCHIVED ||
      fields.includes('accessJson') ||
      fields.includes('archivedAt');
    if (!accessChanged) return;
    await this.runner.enqueueOrRun(event);
  }
}

/** Перевод типа задач в ограниченный доступ: пересчитывает зависимые формулы проектов/папок. */
@Injectable()
export class ProjectFormulaTypeVisibilityHandler {
  static readonly eventType = WORKFLOW_EVENTS.TYPE_UPDATED;
  constructor(private readonly runner: ProjectFormulaRegistryRunner) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const fields = Array.isArray(event.payload.fields) ? event.payload.fields : [];
    const visChanged = fields.some(
      (f) => f === 'config.taskVisibility' || f === 'config.access' || f === 'taskVisibility',
    );
    if (!visChanged) return;
    await this.runner.enqueueOrRun(event);
  }
}
