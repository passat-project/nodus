import { FORMULA_LIMITS, type FormulaHostKind } from '@nodus/contracts';
import type { FormulaDependency } from '@nodus/formula-engine';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
import type { RegistryFormulaValues } from '../../registries/ports/registry-formula-values.port.js';
import type { FormulaPreviewOverride } from '../ports/formula-cells.port.js';
import type { FormulaRecordData } from '../ports/record-values.port.js';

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
