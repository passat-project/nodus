import { Inject, Injectable } from '@nestjs/common';
import {
  PROJECT_EVENTS,
  REGISTRY_EVENTS,
  TASK_EVENTS,
  WORKFLOW_EVENTS,
  projectNodeKindChangedPayloadSchema,
  registryRowCreatedEventPayloadSchema,
  registryRowDeletedEventPayloadSchema,
  registryRowUpdatedEventPayloadSchema,
  taskCreatedPayloadSchema,
  taskDeletedPayloadSchema,
  taskEventBaseSchema,
  taskUpdatedPayloadSchema,
  type DomainEvent,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import {
  TASK_FORMULA_VALUES,
  type TaskFormulaValues,
} from '../../tasks/ports/task-formula-values.port.js';
import { FolderIndicatorRecalcService } from '../indicators/folder-indicator-recalc.service.js';
import { FolderIndicatorsRecalcWorker } from '../indicators/folder-indicators-recalc.worker.js';
import { NodeKindsRepository } from '../project-node-kinds.repository.js';
import { ProjectNodesRepository } from '../project-nodes.repository.js';

/**
 * Общий раннер событийного пересчёта показателей папок (#865, ADR-0042):
 * по списку id папок группирует их по проектам и пересчитывает только те
 * папки, у чьего типа действительно настроены показатели (либо есть непустой
 * кэш после очистки).
 */
@Injectable()
export class FolderIndicatorsEventRunner {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly nodes: ProjectNodesRepository,
    private readonly kinds: NodeKindsRepository,
    private readonly recalc: FolderIndicatorRecalcService,
    private readonly worker: FolderIndicatorsRecalcWorker,
    @Inject(TASK_FORMULA_VALUES) private readonly taskValues: TaskFormulaValues,
  ) {}

  /** Максимальный размер батча папок на одну транзакцию пересчёта показателей. */
  private static readonly RECALC_BATCH_SIZE = 20;

  /** Пересчитать указанные папки по id (с группировкой по проекту, сортировкой и чанкингом ≤ 20). */
  async recalcNodeIds(nodeIds: readonly string[], actorId: string | null): Promise<void> {
    const unique = [...new Set(nodeIds.filter((id) => id.length > 0))];
    if (unique.length === 0) return;
    const rows = await this.nodes.listByIds(unique);
    if (rows.length === 0) return;

    const kinds = await this.kinds.list();
    const kindIdsWithIndicators = new Set(
      kinds.filter((k) => (k.indicators?.length ?? 0) > 0).map((k) => k.id),
    );

    const byProject = new Map<string, string[]>();
    for (const row of rows) {
      const hasStored =
        row.indicatorValues !== null &&
        typeof row.indicatorValues === 'object' &&
        Object.keys(row.indicatorValues as Record<string, unknown>).length > 0;
      if (!kindIdsWithIndicators.has(row.kindId) && !hasStored) continue;
      const list = byProject.get(row.projectId) ?? [];
      list.push(row.id);
      byProject.set(row.projectId, list);
    }
    if (byProject.size === 0) return;

    const stageData =
      typeof this.recalc.prefetchStageData === 'function'
        ? await this.recalc.prefetchStageData()
        : undefined;
    const sortedProjects = [...byProject.entries()].sort(([a], [b]) => a.localeCompare(b));
    for (const [projectId, ids] of sortedProjects) {
      const sortedIds = [...new Set(ids)].sort();
      for (let i = 0; i < sortedIds.length; i += FolderIndicatorsEventRunner.RECALC_BATCH_SIZE) {
        const chunk = sortedIds.slice(i, i + FolderIndicatorsEventRunner.RECALC_BATCH_SIZE);
        await this.txRunner.run((tx) =>
          this.recalc.recalcNodes(tx, projectId, chunk, actorId, stageData),
        );
      }
    }
  }

  /** Найти папку задачи (включая конфиденциальные/ограниченные) и пересчитать её. */
  async recalcForTask(
    taskId: string,
    extraNodeIds: readonly (string | null | undefined)[],
    actorId: string | null,
  ): Promise<void> {
    const nodeIds = extraNodeIds.filter((id): id is string => typeof id === 'string');
    const selection = await this.taskValues.conditionTasks({ kind: 'one', id: taskId });
    const currentNodeId = selection.records[0]?.nodeId ?? null;
    if (currentNodeId) nodeIds.push(currentNodeId);
    await this.recalcNodeIds(nodeIds, actorId);
  }

  /** Пересчитать папку, затронутую изменением строки реестра.
   *  Показатели папок `registry_rows` всегда фильтруются по `nodeId`, поэтому
   *  строки без `nodeId` не затрагивают ни одну папку (ранний выход без скана проекта). */
  async recalcForRegistryRow(
    _registryId: string,
    nodeId: string | null,
    _projectId: string | null,
    actorId: string | null,
  ): Promise<void> {
    if (!nodeId) return;
    await this.recalcNodeIds([nodeId], actorId);
  }

  /** Поставить в очередь фоновый пересчёт вида (смена показателей вида или маршрута). */
  async enqueueKind(kindId: string, actorId: string | null): Promise<void> {
    await this.worker.enqueueKindRecalc(kindId, actorId);
  }

  /** Поставить пересчёт всех видов с показателями по задачам (публикация маршрута). */
  async enqueueTaskIndicatorKinds(actorId: string | null): Promise<void> {
    const kinds = await this.kinds.list();
    for (const kind of kinds) {
      if ((kind.indicators ?? []).some((ind) => ind.source.kind === 'folder_tasks')) {
        await this.worker.enqueueKindRecalc(kind.id, actorId);
      }
    }
  }
}

@Injectable()
export class TaskCreatedFolderIndicatorsHandler {
  static readonly eventType = TASK_EVENTS.CREATED;
  constructor(private readonly runner: FolderIndicatorsEventRunner) {}
  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = taskCreatedPayloadSchema.safeParse(event.payload);
    if (!parsed.success || !parsed.data.nodeId) return;
    await this.runner.recalcNodeIds([parsed.data.nodeId], event.actorId ?? null);
  }
}

@Injectable()
export class TaskUpdatedFolderIndicatorsHandler {
  static readonly eventType = TASK_EVENTS.UPDATED;
  constructor(private readonly runner: FolderIndicatorsEventRunner) {}
  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = taskUpdatedPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    await this.runner.recalcForTask(
      parsed.data.taskId,
      [parsed.data.nodeId, parsed.data.previousNodeId],
      event.actorId ?? null,
    );
  }
}

@Injectable()
export class TaskAssignedFolderIndicatorsHandler {
  static readonly eventType = TASK_EVENTS.ASSIGNED;
  constructor(private readonly runner: FolderIndicatorsEventRunner) {}
  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = taskEventBaseSchema.safeParse(event.payload);
    if (!parsed.success) return;
    await this.runner.recalcForTask(parsed.data.taskId, [], event.actorId ?? null);
  }
}

@Injectable()
export class TaskStageChangedFolderIndicatorsHandler {
  static readonly eventType = TASK_EVENTS.STAGE_CHANGED;
  constructor(private readonly runner: FolderIndicatorsEventRunner) {}
  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = taskEventBaseSchema.safeParse(event.payload);
    if (!parsed.success) return;
    await this.runner.recalcForTask(parsed.data.taskId, [], event.actorId ?? null);
  }
}

@Injectable()
export class TaskDeletedFolderIndicatorsHandler {
  static readonly eventType = TASK_EVENTS.DELETED;
  constructor(private readonly runner: FolderIndicatorsEventRunner) {}
  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = taskDeletedPayloadSchema.safeParse(event.payload);
    if (!parsed.success || !parsed.data.nodeId) return;
    await this.runner.recalcNodeIds([parsed.data.nodeId], event.actorId ?? null);
  }
}

/** Списание и редактирование времени на задаче обновляет сводку часов по папке (#557, #1374). */
@Injectable()
export class TaskTimeLoggedFolderIndicatorsHandler {
  static readonly eventTypes = [TASK_EVENTS.TIME_LOGGED, TASK_EVENTS.TIME_UPDATED] as const;
  constructor(private readonly runner: FolderIndicatorsEventRunner) {}
  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = taskEventBaseSchema.safeParse(event.payload);
    if (!parsed.success) return;
    await this.runner.recalcForTask(parsed.data.taskId, [], event.actorId ?? null);
  }
}

@Injectable()
export class RegistryRowCreatedFolderIndicatorsHandler {
  static readonly eventType = REGISTRY_EVENTS.ROW_CREATED;
  constructor(private readonly runner: FolderIndicatorsEventRunner) {}
  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const p = registryRowCreatedEventPayloadSchema.safeParse(event.payload);
    if (p.success)
      await this.runner.recalcForRegistryRow(
        p.data.registryId,
        p.data.nodeId,
        p.data.projectId,
        event.actorId ?? null,
      );
  }
}

@Injectable()
export class RegistryRowUpdatedFolderIndicatorsHandler {
  static readonly eventType = REGISTRY_EVENTS.ROW_UPDATED;
  constructor(private readonly runner: FolderIndicatorsEventRunner) {}
  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const p = registryRowUpdatedEventPayloadSchema.safeParse(event.payload);
    if (p.success)
      await this.runner.recalcForRegistryRow(
        p.data.registryId,
        p.data.nodeId,
        p.data.projectId,
        event.actorId ?? null,
      );
  }
}

@Injectable()
export class RegistryRowDeletedFolderIndicatorsHandler {
  static readonly eventType = REGISTRY_EVENTS.ROW_DELETED;
  constructor(private readonly runner: FolderIndicatorsEventRunner) {}
  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const p = registryRowDeletedEventPayloadSchema.safeParse(event.payload);
    if (p.success)
      await this.runner.recalcForRegistryRow(
        p.data.registryId,
        p.data.nodeId,
        p.data.projectId,
        event.actorId ?? null,
      );
  }
}

@Injectable()
export class NodeKindChangedFolderIndicatorsHandler {
  static readonly eventType = PROJECT_EVENTS.NODE_KIND_CHANGED;
  constructor(private readonly runner: FolderIndicatorsEventRunner) {}
  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = projectNodeKindChangedPayloadSchema.safeParse(event.payload);
    if (!parsed.success || parsed.data.change !== 'updated') return;
    if (!parsed.data.fields.includes('indicators')) return;
    await this.runner.enqueueKind(parsed.data.kindId, event.actorId ?? null);
  }
}

@Injectable()
export class WorkflowPublishedFolderIndicatorsHandler {
  static readonly eventType = WORKFLOW_EVENTS.PUBLISHED;
  constructor(private readonly runner: FolderIndicatorsEventRunner) {}
  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (event.payload.category !== 'task') return;
    await this.runner.enqueueTaskIndicatorKinds(event.actorId ?? null);
  }
}

/** Смена настроек типа задачи (в т.ч. перевод в `restricted`) пересчитывает
 *  материализованные показатели всех видов папок, ссылающихся на задачи (#865, security). */
@Injectable()
export class ProcessTypeUpdatedFolderIndicatorsHandler {
  static readonly eventType = WORKFLOW_EVENTS.TYPE_UPDATED;
  constructor(private readonly runner: FolderIndicatorsEventRunner) {}
  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (event.payload.category === 'letter') return;
    await this.runner.enqueueTaskIndicatorKinds(event.actorId ?? null);
  }
}
