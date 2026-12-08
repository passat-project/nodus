import {
  ancestorFieldKey,
  listSystemFieldLabel,
  listsStrings,
  type FolderListItem,
  type NodeKind,
  type ProjectNode,
} from '@nodus/contracts';

import type { FilterFieldDef } from './list-filters.js';

/**
 * Общие хелперы для списков папок с родительскими папками (`ancestor.<kindId>`, #469):
 * единая сборка фильтров «Вид папки» + «Папка выше: …» и карты имён предков для групп.
 */

/** Собирает фильтры «Вид папки» (`kind`) и «Папка выше: <Тип>» (`ancestor.<kindId>`) по дереву проекта. */
export function buildFolderKindAndAncestorFilterDefs(
  nodeKinds: readonly Pick<NodeKind, 'id' | 'name' | 'archivedAt'>[] | undefined,
  structureNodes: readonly Pick<ProjectNode, 'id' | 'kindId' | 'name'>[] | undefined,
): FilterFieldDef<FolderListItem>[] {
  const activeKinds = (nodeKinds ?? []).filter((k) => k.archivedAt === null);
  const result: FilterFieldDef<FolderListItem>[] = [];
  if (activeKinds.length > 0) {
    result.push({
      id: 'kind',
      label: listSystemFieldLabel('folder', 'kind'),
      type: 'select',
      options: activeKinds.map((k) => ({ value: k.id, label: k.name })),
      match: (item, value) => typeof value !== 'string' || item.kindId === value,
    });
  }
  const nodesByKind = new Map<string, { value: string; label: string }[]>();
  for (const node of structureNodes ?? []) {
    const list = nodesByKind.get(node.kindId) ?? [];
    list.push({ value: node.id, label: node.name });
    nodesByKind.set(node.kindId, list);
  }
  for (const kind of activeKinds) {
    const options = nodesByKind.get(kind.id);
    if (!options || options.length === 0) continue;
    result.push({
      id: ancestorFieldKey(kind.id),
      label: `${listsStrings.panel.ancestorFieldPrefix}${kind.name}`,
      type: 'select',
      options,
      match: (item, value) => typeof value !== 'string' || item.ancestors?.[kind.id]?.id === value,
    });
  }
  return result;
}

/** Собирает карту `nodeId → name` из дерева структуры проекта и поля `ancestors` строк списка папок. */
export function collectAncestorRowNames(
  structureNodes: readonly Pick<ProjectNode, 'id' | 'name'>[] | undefined,
  items: readonly Pick<FolderListItem, 'ancestors'>[],
): Map<string, string> {
  const names = new Map<string, string>();
  for (const node of structureNodes ?? []) names.set(node.id, node.name);
  for (const item of items) {
    for (const anc of Object.values(item.ancestors ?? {})) {
      if (!names.has(anc.id)) names.set(anc.id, anc.name);
    }
  }
  return names;
}

/**
 * Собирает карту `nodeId → displayTitle/name` папок проекта для подписей заголовков групп
 * задач при серверной группировке по полю `folder` (вкладка «Сметы» и др., #638).
 */
export function collectTaskFolderRowNames(
  structureNodes: readonly { id: string; name: string; displayTitle?: string | null }[] | undefined,
): Map<string, string> {
  const names = new Map<string, string>();
  for (const node of structureNodes ?? []) names.set(node.id, node.displayTitle || node.name);
  return names;
}
