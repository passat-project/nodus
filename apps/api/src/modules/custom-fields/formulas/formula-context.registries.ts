import { FORMULA_LIMITS, type FormulaHostKind } from '@nodus/contracts';
import type { FormulaDependency } from '@nodus/formula-engine';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
import type { RegistryFormulaValues } from '../../registries/ports/registry-formula-values.port.js';
import type { RegistryReader } from '../../registries/ports/registry-reader.port.js';
import type { FormulaPreviewOverride } from '../ports/formula-cells.port.js';
import type { FormulaRecordData } from '../ports/record-values.port.js';
import type { FormulaContextCache } from './formula-context.service.js';

/**
 * Проверяет видимость всех непустых контекстов синтетического хоста (`hostData`,
 * в т.ч. снимка удалённой строки реестра `registry_row_deleted` #636) глазами `actor`.
 * Предотвращает обход видимости секретных проектов, папок, задач, писем и закрытых
 * реестров в `FormulaContextService.build` (fail-closed → `false`).
 */
export async function isSyntheticHostVisible(
  host: FormulaRecordData,
  actor: ProjectActor,
  deps: {
    record: (
      kind: FormulaHostKind,
      id: string,
      actor: ProjectActor | undefined,
      tx: TransactionClient | undefined,
      cache: FormulaContextCache,
    ) => Promise<FormulaRecordData | null>;
    registryReader?: RegistryReader;
  },
  tx: TransactionClient | undefined,
  cache: FormulaContextCache,
): Promise<boolean> {
  if (host.kind === 'registry_row' && host.placeId) {
    if (!deps.registryReader) return false;
    if (!(await deps.registryReader.canViewRegistry(host.placeId, actor))) return false;
  }
  if (host.projectId) {
    if (!(await deps.record('project', host.projectId, actor, tx, cache))) return false;
  }
  if (host.nodeId) {
    const node = await deps.record('node', host.nodeId, actor, tx, cache);
    if (!node) return false;
    if (host.projectId !== null && node.projectId !== host.projectId) return false;
  }
  if (host.parentId) {
    const parentKind: FormulaHostKind = host.kind === 'node' ? 'node' : 'task';
    if (!(await deps.record(parentKind, host.parentId, actor, tx, cache))) return false;
  }
  if (host.letterId) {
    if (!(await deps.record('letter', host.letterId, actor, tx, cache))) return false;
  }
  return true;
}

/**
 * Предзагружает строки реестров для всех узлов `registry_lookup` (ВПР, #636)
 * до загрузки справочников `loadItems`, чтобы enum-колонки строк гидрировались по именам.
 */
export async function preloadRegistryLookups(
  registries: RegistryFormulaValues | undefined,
  deps: readonly FormulaDependency[],
  hostKind: FormulaHostKind,
  host: Pick<FormulaRecordData, 'id' | 'projectId' | 'nodeId'>,
  actor: ProjectActor | undefined,
  tx: TransactionClient | undefined,
): Promise<{ cache: Map<string, FormulaRecordData[]>; overflowed: boolean }> {
  const cache = new Map<string, FormulaRecordData[]>();
  let overflowed = false;
  if (!registries) return { cache, overflowed };
  for (const dep of deps) {
    if (dep.kind !== 'registry_lookup' || !dep.registryId) continue;
    const scope = dep.registryScope ?? 'all';
    const cacheKey = `${dep.registryId}:${scope}`;
    if (cache.has(cacheKey)) continue;
    // Запрашиваем `selection + 1` для честного обнаружения переполнения (как у aggregates).
    const rows = await registries.rowsInScope(
      dep.registryId,
      scope,
      {
        hostKind,
        hostId: host.id,
        projectId: host.projectId,
        nodeId: host.nodeId,
      },
      { actor, limit: FORMULA_LIMITS.selection + 1 },
      tx,
    );
    if (rows.length > FORMULA_LIMITS.selection) {
      overflowed = true;
      cache.set(cacheKey, rows.slice(rows.length - FORMULA_LIMITS.selection));
    } else {
      cache.set(cacheKey, rows);
    }
  }
  return { cache, overflowed };
}

/** Цепочка предков-папок вида `kindId` от корня к ближайшему предку. */
export function folderChainOf(
  hostKind: FormulaHostKind,
  host: Pick<FormulaRecordData, 'parentId' | 'nodeId'>,
  nodes: ReadonlyMap<string, FormulaRecordData>,
  kindId: string,
): FormulaRecordData[] {
  const chain: FormulaRecordData[] = [];
  let currentId: string | null = hostKind === 'node' ? host.parentId : host.nodeId;
  const guard = new Set<string>();
  while (currentId && !guard.has(currentId)) {
    guard.add(currentId);
    const node = nodes.get(currentId);
    if (!node) break;
    if (node.placeId === kindId) chain.push(node);
    currentId = node.parentId;
  }
  return chain.reverse();
}

/** Ближайшая папка вида `kindId` вверх от текущей записи (включая саму папку-хоста). */
export function nearestFolderOf(
  hostKind: FormulaHostKind,
  host: Pick<FormulaRecordData, 'id' | 'nodeId'>,
  nodes: ReadonlyMap<string, FormulaRecordData>,
  kindId: string,
): FormulaRecordData | null {
  let currentId: string | null = hostKind === 'node' ? host.id : host.nodeId;
  const guard = new Set<string>();
  while (currentId && !guard.has(currentId)) {
    guard.add(currentId);
    const node = nodes.get(currentId);
    if (!node) return null;
    if (node.placeId === kindId) return node;
    currentId = node.parentId;
  }
  return null;
}

/** Подмена места (move-preview): дерево/узел задачи как после переноса. */
export function withOverride(
  record: FormulaRecordData,
  override: FormulaPreviewOverride | undefined,
): FormulaRecordData {
  if (!override) return record;
  const nodeId = override.taskNode?.[record.id];
  const parentId = override.nodeParent?.[record.id];
  if (nodeId === undefined && parentId === undefined) return record;
  return {
    ...record,
    ...(nodeId === undefined ? {} : { nodeId }),
    ...(parentId === undefined ? {} : { parentId }),
  };
}

/**
 * Состав «задач папки» с подменой места (move-preview, Р10): задача,
 * которую переносят, ещё лежит в старой папке БД. Без этой подмены дифф
 * показывал бы старую папку с ушедшей задачей и новую — без неё.
 */
export async function resolveNodeTasksAt(
  nodeId: string,
  projectId: string | null,
  override: FormulaPreviewOverride | undefined,
  deps: {
    nodeTasks: (
      nodeId: string,
      projectId: string | null,
      tx?: TransactionClient,
    ) => Promise<FormulaRecordData[]>;
    record: (
      kind: FormulaHostKind,
      id: string,
      actor: ProjectActor | undefined,
      tx: TransactionClient | undefined,
      cache: FormulaContextCache,
    ) => Promise<FormulaRecordData | null>;
  },
  tx: TransactionClient | undefined,
  cache: FormulaContextCache,
): Promise<FormulaRecordData[]> {
  const rows = await deps.nodeTasks(nodeId, projectId, tx);
  const moved = override?.taskNode;
  if (!moved) return rows;
  const movedOut = new Set<string>();
  const movedIn: string[] = [];
  for (const [taskId, target] of Object.entries(moved)) {
    if (target === nodeId) movedIn.push(taskId);
    else movedOut.add(taskId);
  }
  if (movedOut.size === 0 && movedIn.length === 0) return rows;
  const kept = rows.filter((row) => !movedOut.has(row.id));
  const present = new Set(kept.map((row) => row.id));
  for (const taskId of movedIn) {
    if (present.has(taskId)) continue;
    const record = await deps.record('task', taskId, undefined, tx, cache);
    if (!record || record.confidential) continue;
    if ((record.projectId ?? null) !== projectId) continue;
    kept.push(withOverride(record, override));
    present.add(taskId);
  }
  return kept;
}
