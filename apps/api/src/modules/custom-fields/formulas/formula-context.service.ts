import { Inject, Injectable, Optional, forwardRef } from '@nestjs/common';
import type { FormulaAggregateFrom, FormulaHostKind, FormulaNode } from '@nodus/contracts';
import { FORMULA_LIMITS } from '@nodus/contracts';
import type { FormulaRecord, FormulaResolver, FormulaSingleSource } from '@nodus/formula-engine';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { DictionaryItemRef } from '../../dictionaries/ports/dictionary-reader.port.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
import {
  REGISTRY_FORMULA_VALUES,
  type RegistryFormulaValues,
} from '../../registries/ports/registry-formula-values.port.js';
import {
  REGISTRY_READER,
  type RegistryReader,
} from '../../registries/ports/registry-reader.port.js';
import {
  RECORD_VALUES_READER,
  type FormulaRecordData,
  type RecordReadOptions,
  type RecordValuesReader,
} from '../ports/record-values.port.js';
import type { FormulaPreviewOverride } from '../ports/formula-cells.port.js';
import { FORMULA_ENGINE, type FormulaEngine } from '../ports/formula-engine.port.js';
import { buildDepKeys, type FormulaDepKey } from './formula-dep-keys.js';
import { companyRecord, neededSources, resolveRefSource } from './formula-context.helpers.js';
import {
  folderChainOf,
  isSyntheticHostVisible,
  nearestFolderOf,
  preloadRegistryLookups,
  resolveNodeTasksAt,
  withOverride,
} from './formula-context.registries.js';
import type { FormulaRegistrySnapshot } from './formula-meta.service.js';
import { FormulaValuesService } from './formula-values.service.js';

/** Собранный контекст вычисления: резолвер движка + зависимости + хост. */
export interface FormulaContext {
  resolver: FormulaResolver;
  host: FormulaRecordData;
  /** Ключи formula_deps: что должно измениться для пересчёта (Р4). */
  depKeys: FormulaDepKey[];
  /** Выборка агрегата превысила лимит записей (Р13 `selection_limit`). */
  overflowed: boolean;
  /** Конкретные источники выборки, превысившие лимит (BIZ-12: изоляция per-slot). */
  overflowedSources?: ReadonlySet<string>;
  /** Формула места хоста для атрибута (Р6): null — у привязки формулы нет. */
  placeFormula(fieldId: string): FormulaNode | null;
}

/** Кэш источников на одну операцию (#632, Р6 + PERF-02): список из N записей
 *  читает проект/срез папок/справочники/ВПР/активность пользователей один раз. */
export interface FormulaContextCache {
  records: Map<string, Promise<FormulaRecordData | null>>;
  nodes: Map<string, Promise<FormulaRecordData[]>>;
  items: Map<string, DictionaryItemRef>;
  registryLookups?: Map<string, Promise<{ rows: FormulaRecordData[]; overflowed: boolean }>>;
  dictionaryItems?: Map<string, Promise<DictionaryItemRef[]>>;
  activeUsers?: Map<string, boolean>;
}

export function createFormulaCache(): FormulaContextCache {
  return {
    records: new Map(),
    nodes: new Map(),
    items: new Map(),
    registryLookups: new Map(),
    dictionaryItems: new Map(),
    activeUsers: new Map(),
  };
}

export interface FormulaContextArgs {
  hostKind: FormulaHostKind;
  hostId: string;
  asts: readonly FormulaNode[];
  snapshot: FormulaRegistrySnapshot;
  /** Пользовательский путь (evaluate): невидимый хост = null (Р7). */
  actor?: ProjectActor;
  /** Dry-run переноса (move-preview): подмена места без записи в БД. */
  override?: FormulaPreviewOverride;
  /** Синтетический хост (префилл создания, Р12): записи ещё нет — контекст
   *  задаёт место (проект/папка/родитель), значения пустые. */
  hostData?: FormulaRecordData;
}

/**
 * Сборка контекста формулы (#632, Р6/Р7): батч-чтение источников (запись,
 * родитель, проект, срез папок, связанные, компания) и единственная точка
 * фильтрации видимости — резолверы портов. Движок не умеет читать мимо
 * резолвера, поэтому правила Р7 не обходятся ни одним путём вычисления:
 * PUT/evaluate/пересчёт/формула типа/префилл окна.
 */
@Injectable()
export class FormulaContextService {
  constructor(
    @Inject(RECORD_VALUES_READER) private readonly reader: RecordValuesReader,
    @Inject(FORMULA_ENGINE) private readonly engine: FormulaEngine,
    private readonly values: FormulaValuesService,
    @Optional()
    @Inject(forwardRef(() => REGISTRY_FORMULA_VALUES))
    private readonly registries?: RegistryFormulaValues,
    @Optional()
    @Inject(forwardRef(() => REGISTRY_READER))
    private readonly registryReader?: RegistryReader,
  ) {}

  /** Контекст хоста; null — записи нет или она не видна актору (404). */
  async build(
    args: FormulaContextArgs,
    tx?: TransactionClient,
    cache: FormulaContextCache = createFormulaCache(),
  ): Promise<FormulaContext | null> {
    const { hostKind, hostId, asts, snapshot, actor, override } = args;
    // Опции выборок агрегатов (A7-1): актор нужен порту — у безпроектного
    // (личного) хоста выборка сужается до его зоны видимости.
    const selection: RecordReadOptions | undefined = actor ? { actor } : undefined;
    const loaded = args.hostData ?? (await this.record(hostKind, hostId, actor, tx, cache));
    if (!loaded) return null;
    if (args.hostData && actor) {
      const visible = await isSyntheticHostVisible(
        loaded,
        actor,
        { record: this.record.bind(this), registryReader: this.registryReader },
        tx,
        cache,
      );
      if (!visible) return null;
    }
    const host = withOverride(loaded, override);

    const deps = asts.flatMap((ast) => this.engine.extractDeps(ast));
    const needed = neededSources(deps);

    const projectId = hostKind === 'project' ? host.id : host.projectId;
    const project =
      hostKind === 'project'
        ? host
        : projectId
          ? await this.record('project', projectId, undefined, tx, cache)
          : null;

    const nodes =
      needed.folders || needed.nodeTasks
        ? new Map(
            (projectId ? await this.projectNodes(projectId, tx, cache) : []).map((node) => [
              node.id,
              withOverride(node, override),
            ]),
          )
        : new Map<string, FormulaRecordData>();

    // SEC-08: передаём actor, чтобы задачи ограниченных типов проверялись через visibleTasksWhere.
    const parent =
      needed.parent && host.parentId
        ? await this.record('task', host.parentId, actor, tx, cache)
        : null;

    const overflowedSources = new Set<string>();
    const related = new Map<string, FormulaRecordData[]>();
    if (needed.subtasks) {
      const rows = await this.reader.subtasks(host.id, selection, tx);
      if (rows.length > FORMULA_LIMITS.selection) overflowedSources.add('subtasks');
      related.set('subtasks', rows);
    }
    if (needed.nodeTasks) {
      const nodeId = hostKind === 'node' ? host.id : host.nodeId;
      const folder = nodeId ? nodes.get(nodeId) : undefined;
      // Папка обязана принадлежать проекту хоста: аномальный nodeId из
      // чужих данных не должен приносить задачи чужого проекта (Р7).
      if (nodeId && folder) {
        // Задачи папки фильтруются проектом самой папки (A7-2): узел и его
        // задачи обязаны жить в одном проекте.
        const rows = await resolveNodeTasksAt(
          nodeId,
          folder.projectId,
          override,
          { nodeTasks: this.reader.nodeTasks.bind(this.reader), record: this.record.bind(this) },
          tx,
          cache,
        );
        if (rows.length > FORMULA_LIMITS.selection) overflowedSources.add('node_tasks');
        related.set('node_tasks', rows);
      }
    }
    for (const dep of deps) {
      if (dep.kind !== 'related' || dep.selector !== 'relations') continue;
      if (!dep.relation || !dep.direction || host.kind !== 'task') continue;
      // Связи: каждая пара вид+направление — своя выборка и свой ключ (Р2):
      // формула может агрегировать несколько видов связей сразу.
      const key = `relations:${dep.relation}:${dep.direction}`;
      if (related.has(key)) continue;
      const rows = await this.reader.relatedTasks(
        host.id,
        dep.relation,
        dep.direction,
        selection,
        tx,
      );
      if (rows.length > FORMULA_LIMITS.selection) overflowedSources.add(key);
      related.set(key, rows);
    }

    // Цели атрибутов-ссылок — предзагружаем ДО пачки справочников (иначе
    // enum/multienum у целевой записи не попадут в items и отдадутся UUID).
    const refCache = new Map<number, FormulaRecordData | null>();
    const refRecord = async (number: number): Promise<FormulaRecordData | null> => {
      const cached = refCache.get(number);
      if (cached !== undefined) return cached;
      const target = await resolveRefSource(host, number, snapshot, tx, cache, this, actor);
      refCache.set(number, target);
      return target;
    };
    if (needed.refs) {
      for (const dep of deps) {
        // Системное поле цели ссылки (`{Ссылка · Название}`) тоже требует
        // предзагрузки цели — иначе резолвер всегда отдаёт null (Р2).
        if ((dep.kind === 'ref' || dep.kind === 'system') && dep.refField !== undefined) {
          await refRecord(dep.refField);
        }
      }
    }

    // Строки реестров для узлов ВПР (`registry_lookup`, #636) — предзагружаем
    // ДО `loadItems`, переиспользуя общий `cache` страницы (PERF-02).
    const { cache: registryLookupCache, overflowedKeys } = await preloadRegistryLookups(
      this.registries,
      deps,
      hostKind,
      host,
      actor,
      tx,
      cache,
    );
    for (const key of overflowedKeys) overflowedSources.add(key);
    const overflowed = overflowedSources.size > 0;

    const company = companyRecord(snapshot);

    // Справочники — одной пачкой по всем записям, которые увидят формулы
    // (включая предзагруженные цели атрибутов-ссылок и строки реестров ВПР).
    const records: Pick<FormulaRecordData, 'values'>[] = [
      host,
      ...(project ? [project] : []),
      ...(parent ? [parent] : []),
    ];
    records.push(...nodes.values());
    for (const rows of related.values()) records.push(...rows);
    for (const rows of registryLookupCache.values()) records.push(...rows);
    for (const target of refCache.values()) {
      if (target) records.push(target);
    }
    records.push(company);
    const items = await this.values.loadItems(records, snapshot.byId, tx, cache.items);

    const toRecord = (data: FormulaRecordData | null): FormulaRecord | null =>
      data ? this.values.toRecord(data, snapshot.byNumber, items) : null;
    const hostRecord = this.values.toRecord(host, snapshot.byNumber, items);

    const chainOf = (kindId: string) => folderChainOf(hostKind, host, nodes, kindId);
    const nearestFolder = (kindId: string) => nearestFolderOf(hostKind, host, nodes, kindId);

    const visibleParent = (): FormulaRecordData | null => {
      // Р7 (в) + SEC-08: родитель — только тот же проект, не конфиденциальный,
      // а без актора (фоновый пересчёт общей ячейки) — также не ограниченного типа.
      if (
        !parent ||
        parent.confidential ||
        (!actor && parent.restricted) ||
        host.projectId === null
      ) {
        return null;
      }
      if ((parent.projectId ?? null) !== host.projectId) return null;
      return parent;
    };

    const resolver: FormulaResolver = {
      single: (source: FormulaSingleSource) => {
        switch (source.kind) {
          case 'self':
            return hostRecord;
          case 'parent_task':
            return toRecord(visibleParent());
          case 'folder_nearest':
            return toRecord(nearestFolder(source.kindId));
          case 'project':
            return toRecord(project);
          case 'company':
            return this.values.toRecord(company, snapshot.byNumber, items);
          case 'ref_field':
            return toRecord(refCache.get(source.field) ?? null);
          default:
            return null;
        }
      },
      select: (from: FormulaAggregateFrom) => {
        if (from.kind === 'folder_chain') {
          return chainOf(from.kindId)
            .map((node) => this.values.toRecord(node, snapshot.byNumber, items))
            .filter((record): record is FormulaRecord => record !== null);
        }
        const selector = from.selector;
        const rows =
          selector.kind === 'subtasks'
            ? (related.get('subtasks') ?? [])
            : selector.kind === 'node_tasks'
              ? (related.get('node_tasks') ?? [])
              : (related.get(`relations:${selector.relation}:${selector.direction}`) ?? []);
        return rows
          .map((row) => this.values.toRecord(row, snapshot.byNumber, items))
          .filter((record): record is FormulaRecord => record !== null);
      },
      selectRegistry: (registryId: string, scope) => {
        const rows = registryLookupCache.get(`${registryId}:${scope}`) ?? [];
        return rows
          .map((row) => this.values.toRecord(row, snapshot.byNumber, items))
          .filter((record): record is FormulaRecord => record !== null);
      },
    };

    return {
      resolver,
      host,
      depKeys: buildDepKeys({
        host,
        hostKind,
        project,
        nodes,
        parent: visibleParent(),
        related,
        asts,
        deps,
        snapshot,
      }),
      overflowed,
      overflowedSources,
      placeFormula: (fieldId: string) =>
        host.placeId
          ? (snapshot.bindingFormulas
              .get(host.placeId)
              ?.find((entry) => entry.definitionId === fieldId)?.ast ?? null)
          : null,
    };
  }

  /** Запись-источник с кэшем операции: один проект/родитель на страницу. */
  async record(
    kind: FormulaHostKind,
    id: string,
    actor: ProjectActor | undefined,
    tx: TransactionClient | undefined,
    cache: FormulaContextCache,
  ): Promise<FormulaRecordData | null> {
    const key = `${kind}:${id}:${actor?.id ?? '-'}`;
    const cached = cache.records.get(key);
    if (cached) return cached;
    const promise = this.reader.record(kind, id, actor ? { actor } : undefined, tx);
    cache.records.set(key, promise);
    return promise;
  }

  private async projectNodes(
    projectId: string,
    tx: TransactionClient | undefined,
    cache: FormulaContextCache,
  ): Promise<FormulaRecordData[]> {
    const cached = cache.nodes.get(projectId);
    if (cached) return cached;
    const promise = this.reader.projectNodes(projectId, tx);
    cache.nodes.set(projectId, promise);
    return promise;
  }
}
