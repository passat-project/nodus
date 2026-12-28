import type { ProcessCategory } from '@nodus/contracts';

import type { ProcessTypesRepository } from '../types/process-types.repository.js';
import { parseReadOnlyFields, type WorkflowRepository } from '../workflow/workflow.repository.js';
import type {
  CatalogStage,
  CatalogStageFlag,
  CatalogStageWithType,
} from './process-catalog-reader.port.js';
import { computeStageBulkTransitionMap } from './stage-bulk-transitions.helper.js';

const STAGE_CACHE_TTL_MS = 30_000;

/**
 * Короткий 30-секундный кэш + singleflight + epoch для флагов и каталога стадий
 * категории процессов (#1431, #1970): снимает N+1 и повторные SELECT при массовом чтении
 * `/letters/counters`, канбанов и каталога одного типа с метаданными массовых переходов;
 * мгновенно сбрасывается через `invalidate()` при публикации маршрута или правке типа процесса.
 */
export class StageCatalogCache {
  private epoch = 0;
  private readonly flagsCache = new Map<
    ProcessCategory,
    { data: CatalogStageFlag[]; expiresAt: number }
  >();
  private readonly flagsInFlight = new Map<string, Promise<CatalogStageFlag[]>>();
  private readonly catalogCache = new Map<
    ProcessCategory,
    { data: CatalogStageWithType[]; expiresAt: number }
  >();
  private readonly catalogInFlight = new Map<string, Promise<CatalogStageWithType[]>>();
  private readonly workflowStagesCache = new Map<
    string,
    { data: CatalogStage[]; expiresAt: number }
  >();
  private readonly workflowStagesInFlight = new Map<string, Promise<CatalogStage[]>>();

  constructor(
    private readonly types: ProcessTypesRepository,
    private readonly workflows: WorkflowRepository,
  ) {}

  /** Полный сброс кэшей и эпохи (вызывается из `StageFlagsCacheInvalidatorHandler`). */
  invalidate(): void {
    this.epoch += 1;
    this.flagsCache.clear();
    this.flagsInFlight.clear();
    this.catalogCache.clear();
    this.catalogInFlight.clear();
    this.workflowStagesCache.clear();
    this.workflowStagesInFlight.clear();
  }

  /**
   * Загрузка и кэш живых стадий конкретного маршрута вместе с метаданными массовых переходов
   * (`bulkDirectFromStageIds` / `bulkFormOnlyFromStageIds`, #1970) без чтения `workflow_actions`.
   */
  async getWorkflowStagesWithBulkMeta(workflowId: string): Promise<CatalogStage[]> {
    const cached = this.workflowStagesCache.get(workflowId);
    if (cached && cached.expiresAt > Date.now()) return cached.data;
    const epochAtStart = this.epoch;
    const key = `${epochAtStart}:${workflowId}`;
    const inflight = this.workflowStagesInFlight.get(key);
    if (inflight) return inflight;
    const request = (async (): Promise<CatalogStage[]> => {
      if (typeof this.workflows.findTransitionsForBulk === 'function') {
        const [stages, transitions] = await Promise.all([
          this.workflows.findStages(workflowId),
          this.workflows.findTransitionsForBulk(workflowId),
        ]);
        const bulkMap = computeStageBulkTransitionMap(stages, transitions);
        return stages.map((s) => ({
          ...s,
          readOnlyFields: parseReadOnlyFields(s.readOnlyFields),
          ...(bulkMap.get(s.id) ?? {}),
        }));
      }
      if (typeof this.workflows.load === 'function') {
        const loaded = await this.workflows.load(workflowId);
        const bulkMap = computeStageBulkTransitionMap(loaded.stages, loaded.transitions);
        return loaded.stages.map((s) => ({
          ...s,
          archivedAt: null,
          readOnlyFields: s.readOnlyFields ?? [],
          ...(bulkMap.get(s.id) ?? {}),
        }));
      }
      const stages = await this.workflows.findStages(workflowId);
      return stages.map((s) => ({
        ...s,
        readOnlyFields: parseReadOnlyFields(s.readOnlyFields),
      }));
    })()
      .then((data) => {
        if (this.epoch === epochAtStart) {
          this.workflowStagesCache.set(workflowId, {
            data,
            expiresAt: Date.now() + STAGE_CACHE_TTL_MS,
          });
        }
        return data;
      })
      .finally(() => {
        this.workflowStagesInFlight.delete(key);
      });
    this.workflowStagesInFlight.set(key, request);
    return request;
  }

  /** Батчевая загрузка и кэш полного каталога живых стадий категории без N+1. */
  async getAllStagesCatalog(category: ProcessCategory): Promise<CatalogStageWithType[]> {
    const cached = this.catalogCache.get(category);
    if (cached && cached.expiresAt > Date.now()) return cached.data;
    const epochAtStart = this.epoch;
    const key = `${epochAtStart}:${category}`;
    const inflight = this.catalogInFlight.get(key);
    if (inflight) return inflight;
    const request = (async (): Promise<CatalogStageWithType[]> => {
      const [types, workflowMap] = await Promise.all([
        this.types.list('exclude', category),
        this.types.workflowMap(),
      ]);
      const workflowIds = [
        ...new Set(types.flatMap((t) => (workflowMap.has(t.id) ? [workflowMap.get(t.id)!] : []))),
      ];
      if (workflowIds.length === 0) return [];
      const allStages = await this.workflows.findStagesOfWorkflows(workflowIds);
      const byWorkflow = new Map<string, typeof allStages>();
      for (const stage of allStages) {
        const list = byWorkflow.get(stage.workflowId) ?? [];
        list.push(stage);
        byWorkflow.set(stage.workflowId, list);
      }
      const result: CatalogStageWithType[] = [];
      for (const type of types) {
        const wfId = workflowMap.get(type.id);
        if (!wfId) continue;
        for (const s of byWorkflow.get(wfId) ?? []) {
          result.push({
            ...s,
            readOnlyFields: parseReadOnlyFields(s.readOnlyFields),
            typeId: type.id,
            typeName: type.name,
          });
        }
      }
      return result;
    })()
      .then((data) => {
        if (this.epoch === epochAtStart) {
          this.catalogCache.set(category, { data, expiresAt: Date.now() + STAGE_CACHE_TTL_MS });
        }
        return data;
      })
      .finally(() => {
        this.catalogInFlight.delete(key);
      });
    this.catalogInFlight.set(key, request);
    return request;
  }

  /** Батчевая загрузка и кэш живых флагов стадий категории (для счётчиков писем/задач). */
  async getLiveStageFlags(category: ProcessCategory): Promise<CatalogStageFlag[]> {
    const cached = this.flagsCache.get(category);
    if (cached && cached.expiresAt > Date.now()) return cached.data;
    const epochAtStart = this.epoch;
    const key = `${epochAtStart}:${category}`;
    const inflight = this.flagsInFlight.get(key);
    if (inflight) return inflight;
    const request = (async (): Promise<CatalogStageFlag[]> => {
      const [types, workflowMap] = await Promise.all([
        this.types.list('exclude', category),
        this.types.workflowMap(),
      ]);
      const workflowIds = [
        ...new Set(types.flatMap((t) => (workflowMap.has(t.id) ? [workflowMap.get(t.id)!] : []))),
      ];
      if (workflowIds.length === 0) return [];
      const stages = await this.workflows.findStagesOfWorkflows(workflowIds);
      return stages.map((s) => ({
        id: s.id,
        workflowId: s.workflowId,
        code: s.code ?? null,
        sortOrder: s.sortOrder,
        systemState: s.systemState,
        outcome: s.outcome,
        resultIssued: s.resultIssued,
      }));
    })()
      .then((data) => {
        if (this.epoch === epochAtStart) {
          this.flagsCache.set(category, { data, expiresAt: Date.now() + STAGE_CACHE_TTL_MS });
        }
        return data;
      })
      .finally(() => {
        this.flagsInFlight.delete(key);
      });
    this.flagsInFlight.set(key, request);
    return request;
  }
}
