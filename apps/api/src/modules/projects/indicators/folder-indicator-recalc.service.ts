import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  PROJECT_EVENTS,
  folderIndicatorValuesSchema,
  type CustomFieldDefinition,
  type FolderIndicatorDef,
  type FolderIndicatorValues,
  type NodeKind,
} from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { buildStageFlagIndex } from '../../../core/lists/list-ext-sql.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import {
  REGISTRY_FORMULA_VALUES,
  type FolderIndicatorRegistrySource,
  type RegistryFormulaValues,
} from '../../registries/ports/registry-formula-values.port.js';
import {
  TASK_FORMULA_VALUES,
  type TaskFormulaValues,
} from '../../tasks/ports/task-formula-values.port.js';
import {
  FOLDER_WORKFLOW_BRIDGE,
  type FolderStageIndex,
  type FolderStageInfo,
  type FolderWorkflowBridge,
} from '../../workflows/ports/folder-workflow-bridge.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import { projectAudience } from '../project-audience.js';
import { NodeKindsRepository } from '../project-node-kinds.repository.js';
import { ProjectNodesRepository } from '../project-nodes.repository.js';
import { ProjectParticipantsRepository } from '../project-participants.repository.js';
import { ProjectValuesWriter } from '../project-values.writer.js';
import { ProjectsRepository } from '../projects.repository.js';
import {
  evaluateFolderIndicator,
  type FolderIndicatorEvalContext,
  type FolderStageMeta,
} from './folder-indicator.evaluator.js';

/** Предзагруженные вне транзакции справочники стадий (защита пула БД от вложенных чтений внутри tx). */
export interface PrefetchedFolderStageData {
  stageFlagsRaw: Awaited<ReturnType<ProcessCatalogReader['liveStageFlags']>>;
  stageCatalog: Awaited<ReturnType<ProcessCatalogReader['stagesCatalog']>>;
}

/**
 * Сервис пересчёта и материализации показателей папки (#865, ADR-0042):
 * вычисляет значения всех показателей типа папки по открытым задачам и
 * строкам реестров в рамке папки, сравнивает со старым `indicator_values`
 * и обновляет колонку + эмитит `project.node_indicators_updated` только
 * при фактическом изменении значений.
 */
@Injectable()
export class FolderIndicatorRecalcService {
  constructor(
    private readonly nodes: ProjectNodesRepository,
    private readonly kinds: NodeKindsRepository,
    private readonly projects: ProjectsRepository,
    private readonly participants: ProjectParticipantsRepository,
    private readonly writer: ProjectValuesWriter,
    private readonly eventBus: EventBus,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly registry: CustomFieldRegistry,
    @Inject(TASK_FORMULA_VALUES) private readonly taskValues: TaskFormulaValues,
    @Inject(PROCESS_CATALOG_READER) private readonly catalog: ProcessCatalogReader,
    @Inject(FOLDER_WORKFLOW_BRIDGE) private readonly workflowBridge: FolderWorkflowBridge,
    @Optional()
    @Inject(REGISTRY_FORMULA_VALUES)
    private readonly registryValues?: RegistryFormulaValues,
  ) {}

  /** Загружает справочники стадий задач вне транзакции для переиспользования в пачке `recalcNodes`. */
  async prefetchStageData(): Promise<PrefetchedFolderStageData> {
    const [stageFlagsRaw, stageCatalog] = await Promise.all([
      this.catalog.liveStageFlags('task'),
      this.catalog.stagesCatalog({ category: 'task' }),
    ]);
    return { stageFlagsRaw, stageCatalog };
  }

  /** Пересчитать показатели одной папки в транзакции; возвращает признак изменения и актуальные значения. */
  async recalcNode(
    tx: TransactionClient,
    projectId: string,
    nodeId: string,
    actorId: string | null,
    opts: {
      emitEvent?: boolean;
      skipStructureLock?: boolean;
      stageData?: PrefetchedFolderStageData;
      definitions?: readonly CustomFieldDefinition[];
      kindCache?: Map<string, NodeKind | null>;
    } = {},
  ): Promise<{ changed: boolean; values: FolderIndicatorValues }> {
    if (opts.skipStructureLock) {
      await this.nodes.lockNode(tx, projectId, nodeId);
    } else {
      await this.writer.lockNode(tx, projectId, nodeId);
    }
    const node = await this.nodes.findInProject(projectId, nodeId, tx);
    if (!node) return { changed: false, values: {} };
    let kind: NodeKind | null;
    if (opts.kindCache?.has(node.kindId)) {
      kind = opts.kindCache.get(node.kindId) ?? null;
    } else {
      kind = await this.kinds.findById(node.kindId, tx);
      opts.kindCache?.set(node.kindId, kind);
    }
    const indicators = kind?.indicators ?? [];
    const prev = parseStoredIndicatorValues(node.indicatorValues);

    if (indicators.length === 0) {
      if (Object.keys(prev).length === 0) return { changed: false, values: {} };
      await this.nodes.update(tx, nodeId, { indicatorValues: {} as Prisma.InputJsonValue });
      if (opts.emitEvent !== false) {
        await this.emitUpdated(tx, projectId, nodeId, Object.keys(prev), actorId);
      }
      return { changed: true, values: {} };
    }

    const evalCtx = await this.buildEvalContext(
      tx,
      projectId,
      nodeId,
      indicators,
      opts.stageData,
      opts.definitions,
    );
    const next: FolderIndicatorValues = {};
    for (const def of indicators) {
      next[def.id] = evaluateFolderIndicator(def, evalCtx);
    }

    if (sameIndicatorValues(prev, next)) return { changed: false, values: prev };

    await this.nodes.update(tx, nodeId, {
      indicatorValues: next as unknown as Prisma.InputJsonValue,
    });
    if (opts.emitEvent !== false) {
      await this.emitUpdated(tx, projectId, nodeId, Object.keys(next), actorId);
    }
    return { changed: true, values: next };
  }

  /** Пересчитать набор папок проекта в детерминированном порядке с единым локом структуры и кэшем справочников. */
  async recalcNodes(
    tx: TransactionClient,
    projectId: string,
    nodeIds: readonly string[],
    actorId: string | null,
    stageData?: PrefetchedFolderStageData,
  ): Promise<void> {
    const unique = [...new Set(nodeIds)].sort();
    if (unique.length === 0) return;
    // Замок структуры проекта берём один раз на всю пачку (канон `projects → structure → node`).
    if (
      typeof this.nodes.lockStructure === 'function' &&
      typeof this.nodes.lockNode === 'function'
    ) {
      await this.nodes.lockStructure(tx, projectId);
    }
    const definitions = await this.registry.definitions({}, tx);
    const kindCache = new Map<string, NodeKind | null>();
    const skipStructureLock =
      typeof this.nodes.lockStructure === 'function' && typeof this.nodes.lockNode === 'function';
    for (const nodeId of unique) {
      await this.recalcNode(tx, projectId, nodeId, actorId, {
        skipStructureLock,
        stageData,
        definitions,
        kindCache,
      });
    }
  }

  /** Собрать контекст данных для вычисления всех показателей одной папки. */
  private async buildEvalContext(
    tx: TransactionClient,
    projectId: string,
    nodeId: string,
    indicators: readonly FolderIndicatorDef[],
    prefetchedStageData?: PrefetchedFolderStageData,
    prefetchedDefinitions?: readonly CustomFieldDefinition[],
  ): Promise<FolderIndicatorEvalContext> {
    const needsTasks = indicators.some((ind) => ind.source.kind === 'folder_tasks');
    const registryIds = [
      ...new Set(
        indicators
          .filter((ind) => ind.source.kind === 'registry_rows')
          .map((ind) => (ind.source as { registryId: string }).registryId),
      ),
    ];

    const [tasks, stageFlagsRaw, stageCatalog, definitions] = await Promise.all([
      needsTasks || registryIds.length > 0
        ? (this.taskValues.folderIndicatorTasks?.(nodeId, projectId, tx) ?? Promise.resolve([]))
        : Promise.resolve([]),
      needsTasks
        ? prefetchedStageData
          ? Promise.resolve(prefetchedStageData.stageFlagsRaw)
          : this.catalog.liveStageFlags('task')
        : Promise.resolve([]),
      needsTasks
        ? prefetchedStageData
          ? Promise.resolve(prefetchedStageData.stageCatalog)
          : this.catalog.stagesCatalog({ category: 'task' })
        : Promise.resolve([]),
      prefetchedDefinitions
        ? Promise.resolve(prefetchedDefinitions)
        : this.registry.definitions({}, tx),
    ]);

    const openTaskIds = new Set(tasks.map((task) => task.id));
    const registryRows = new Map<string, readonly FolderIndicatorRegistrySource[]>();
    if (registryIds.length > 0 && this.registryValues?.folderIndicatorRows) {
      const loaded = await Promise.all(
        registryIds.map(async (registryId) => {
          const rows = await this.registryValues!.folderIndicatorRows!(
            registryId,
            projectId,
            nodeId,
            openTaskIds,
            tx,
          );
          return [registryId, rows] as const;
        }),
      );
      for (const [registryId, rows] of loaded) registryRows.set(registryId, rows);
    }

    const stageFlags = buildStageFlagIndex(stageFlagsRaw);
    const stageMeta = new Map<string, FolderStageMeta>();
    const stagesByType = new Map<string, Map<string, FolderStageInfo>>();
    const flagById = new Map(stageFlagsRaw.map((f) => [f.id, f]));

    const sortedCatalog = [...stageCatalog].sort(
      (a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id),
    );
    for (const stage of sortedCatalog) {
      stageMeta.set(stage.id, { name: stage.name, color: stage.color });
      let byStage = stagesByType.get(stage.typeId);
      if (!byStage) {
        byStage = new Map();
        stagesByType.set(stage.typeId, byStage);
      }
      byStage.set(stage.id, {
        systemState: stage.systemState,
        outcome: stage.outcome,
        resultIssued: flagById.get(stage.id)?.resultIssued ?? false,
      });
    }

    const stageIndex: FolderStageIndex = { stages: stagesByType };
    const defs = new Map(definitions.map((d) => [d.id, d]));

    return {
      tasks,
      registryRows,
      stageFlags,
      stageIndex,
      stageMeta,
      defs,
      predicatePasses: (row, predicate, idx, fieldDefs) =>
        this.workflowBridge.predicatePasses(row, predicate, idx, fieldDefs),
    };
  }

  private async emitUpdated(
    tx: TransactionClient,
    projectId: string,
    nodeId: string,
    indicatorIds: string[],
    actorId: string | null,
  ): Promise<void> {
    const project = await this.projects.findById(projectId, tx);
    await this.eventBus.emit(
      tx,
      PROJECT_EVENTS.NODE_INDICATORS_UPDATED,
      {
        projectId,
        nodeId,
        indicatorIds,
        ...(project ? { audience: await projectAudience(this.participants, project, tx) } : {}),
      },
      { actorId, aggregateType: 'project_node', aggregateId: nodeId },
    );
  }
}

/** Толерантное чтение сохранённого JSONB `indicator_values`. */
export function parseStoredIndicatorValues(raw: unknown): FolderIndicatorValues {
  const parsed = folderIndicatorValuesSchema.safeParse(raw);
  return parsed.success ? parsed.data : {};
}

/** Глубокое сравнение двух карт показателей (без ложных срабатываний на порядок ключей). */
function sameIndicatorValues(a: FolderIndicatorValues, b: FolderIndicatorValues): boolean {
  const keysA = Object.keys(a).sort();
  const keysB = Object.keys(b).sort();
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    if (keysA[i] !== keysB[i]) return false;
    if (stableJson(a[keysA[i]!]) !== stableJson(b[keysB[i]!])) return false;
  }
  return true;
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`;
}
