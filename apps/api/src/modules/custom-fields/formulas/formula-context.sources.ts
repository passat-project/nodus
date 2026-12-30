import type { FormulaHostKind, FormulaNode } from '@nodus/contracts';
import { FORMULA_LIMITS } from '@nodus/contracts';
import type { FormulaDependency, FormulaRecord } from '@nodus/formula-engine';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import {
  isSnapshotDayOff,
  type WorkCalendarSnapshot,
} from '../../calendar/ports/work-calendar-reader.port.js';
import type { EmployeeFormulaRecord } from '../../directory/ports/employee-formula-values.port.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
import type { FormulaPreviewOverride } from '../ports/formula-cells.port.js';
import type {
  FormulaRecordData,
  RecordReadOptions,
  RecordValuesReader,
} from '../ports/record-values.port.js';
import type { LoadedEmployeeSources } from './formula-context.employees.js';
import {
  collectContextRecords,
  createFormulaResolver,
  type NeededSources,
} from './formula-context.helpers.js';
import { resolveRefSource } from './formula-context.helpers.js';
import {
  folderChainOf,
  nearestFolderOf,
  resolveNodeTasksAt,
} from './formula-context.registries.js';
import type {
  FormulaContext,
  FormulaContextCache,
  FormulaContextService,
} from './formula-context.service.js';
import { buildDepKeys } from './formula-dep-keys.js';
import type { FormulaRegistrySnapshot } from './formula-meta.service.js';
import type { FormulaValuesService } from './formula-values.service.js';

/** Зависимости для загрузки связанных выборок и ссылочных записей контекста формулы. */
export interface FormulaContextSourceDeps {
  reader: RecordValuesReader;
  record: FormulaContextService['record'];
}

/** Загружает связанные выборки (`subtasks`, `node_tasks`, `relations`) и фиксирует переполнение лимита. */
export async function loadRelatedSources(params: {
  deps: FormulaContextSourceDeps;
  hostKind: FormulaHostKind;
  host: FormulaRecordData;
  nodes: ReadonlyMap<string, FormulaRecordData>;
  needed: NeededSources;
  formulaDeps: readonly FormulaDependency[];
  selection: RecordReadOptions | undefined;
  override: FormulaPreviewOverride | undefined;
  overflowedSources: Set<string>;
  tx: TransactionClient | undefined;
  cache: FormulaContextCache;
}): Promise<Map<string, FormulaRecordData[]>> {
  const {
    deps,
    hostKind,
    host,
    nodes,
    needed,
    formulaDeps,
    selection,
    override,
    overflowedSources,
    tx,
    cache,
  } = params;
  const related = new Map<string, FormulaRecordData[]>();
  if (needed.subtasks) {
    const rows = await deps.reader.subtasks(host.id, selection, tx);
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
        { nodeTasks: deps.reader.nodeTasks.bind(deps.reader), record: deps.record },
        tx,
        cache,
      );
      if (rows.length > FORMULA_LIMITS.selection) overflowedSources.add('node_tasks');
      related.set('node_tasks', rows);
    }
  }
  for (const dep of formulaDeps) {
    if (dep.kind !== 'related' || dep.selector !== 'relations') continue;
    if (!dep.relation || !dep.direction || host.kind !== 'task') continue;
    // Связи: каждая пара вид+направление — своя выборка и свой ключ (Р2):
    // формула может агрегировать несколько видов связей сразу.
    const key = `relations:${dep.relation}:${dep.direction}`;
    if (related.has(key)) continue;
    const rows = await deps.reader.relatedTasks(
      host.id,
      dep.relation,
      dep.direction,
      selection,
      tx,
    );
    if (rows.length > FORMULA_LIMITS.selection) overflowedSources.add(key);
    related.set(key, rows);
  }
  return related;
}

/** Предзагружает целевые записи атрибутов-ссылок (`ref_field`) до загрузки справочников. */
export async function preloadRefSources(params: {
  host: FormulaRecordData;
  needed: NeededSources;
  deps: readonly FormulaDependency[];
  snapshot: FormulaRegistrySnapshot;
  refEmployeeCache: ReadonlyMap<number, unknown>;
  tx: TransactionClient | undefined;
  cache: FormulaContextCache;
  contextService: FormulaContextService;
  visibilityActor: ProjectActor | undefined;
}): Promise<Map<number, FormulaRecordData | null>> {
  const {
    host,
    needed,
    deps,
    snapshot,
    refEmployeeCache,
    tx,
    cache,
    contextService,
    visibilityActor,
  } = params;
  const refCache = new Map<number, FormulaRecordData | null>();
  if (!needed.refs) return refCache;
  for (const dep of deps) {
    // Системное поле цели ссылки (`{Ссылка · Название}`) тоже требует
    // предзагрузки цели — иначе резолвер всегда отдаёт null (Р2).
    if ((dep.kind !== 'ref' && dep.kind !== 'system') || dep.refField === undefined) continue;
    const number = dep.refField;
    if (refEmployeeCache.has(number) || refCache.has(number)) continue;
    const target = await resolveRefSource(
      host,
      number,
      snapshot,
      tx,
      cache,
      contextService,
      visibilityActor,
    );
    refCache.set(number, target);
  }
  return refCache;
}

/** Гидрирует справочники контекста формулы, собирает `FormulaResolver` и ключи зависимостей. */
export async function assembleFormulaContext(params: {
  values: FormulaValuesService;
  hostKind: FormulaHostKind;
  host: FormulaRecordData;
  project: FormulaRecordData | null;
  visibleParentRow: FormulaRecordData | null;
  nodes: ReadonlyMap<string, FormulaRecordData>;
  related: ReadonlyMap<string, FormulaRecordData[]>;
  registryLookupCache: ReadonlyMap<string, FormulaRecordData[]>;
  refCache: ReadonlyMap<number, FormulaRecordData | null>;
  company: Pick<FormulaRecordData, 'values' | 'system'>;
  employees: LoadedEmployeeSources;
  workCalendarSnapshot?: WorkCalendarSnapshot | null;
  asts: readonly FormulaNode[];
  deps: readonly FormulaDependency[];
  snapshot: FormulaRegistrySnapshot;
  actingUserId: string | undefined;
  overflowedSources: ReadonlySet<string>;
  tx: TransactionClient | undefined;
  cache: FormulaContextCache;
}): Promise<FormulaContext> {
  const {
    values,
    hostKind,
    host,
    project,
    visibleParentRow,
    nodes,
    related,
    registryLookupCache,
    refCache,
    company,
    employees,
    workCalendarSnapshot,
    asts,
    deps,
    snapshot,
    actingUserId,
    overflowedSources,
    tx,
    cache,
  } = params;
  // Справочники — одной пачкой по всем записям, которые увидят формулы.
  const records = collectContextRecords({
    host,
    project,
    parent: visibleParentRow,
    nodes,
    related,
    registryLookupCache,
    refCache,
    company,
    employees: employees.all,
  });
  const items = await values.loadItems(records, snapshot.byId, tx, cache.items);
  const toRecord = (data: FormulaRecordData | null): FormulaRecord | null =>
    data ? values.toRecord(data, snapshot.byNumber, items) : null;
  const toEmployeeRecord = (data: EmployeeFormulaRecord | null): FormulaRecord | null =>
    data ? values.toRecord(data, snapshot.byNumber, items) : null;
  const resolver = createFormulaResolver({
    hostRecord: values.toRecord(host, snapshot.byNumber, items),
    visibleParent: () => visibleParentRow,
    nearestFolder: (kindId: string) => nearestFolderOf(hostKind, host, nodes, kindId),
    chainOf: (kindId: string) => folderChainOf(hostKind, host, nodes, kindId),
    project,
    company: values.toRecord(company, snapshot.byNumber, items),
    refCache,
    refEmployeeCache: employees.refEmployeeCache,
    currentUser: employees.currentUser,
    recordUsers: employees.recordUsers,
    related,
    registryLookupCache,
    toRecord,
    toEmployeeRecord,
    ...(workCalendarSnapshot
      ? { isDayOff: (isoDate: string) => isSnapshotDayOff(isoDate, workCalendarSnapshot) }
      : {}),
  });
  return {
    resolver,
    host,
    ...(actingUserId ? { actingUserId } : {}),
    depKeys: buildDepKeys({
      host,
      hostKind,
      project,
      nodes,
      parent: visibleParentRow,
      related,
      asts,
      deps,
      snapshot,
    }),
    overflowed: overflowedSources.size > 0,
    overflowedSources,
    placeFormula: (fieldId: string) =>
      host.placeId
        ? (snapshot.bindingFormulas
            .get(host.placeId)
            ?.find((entry) => entry.definitionId === fieldId)?.ast ?? null)
        : null,
  };
}
