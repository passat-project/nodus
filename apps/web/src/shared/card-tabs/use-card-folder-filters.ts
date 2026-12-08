import { useMemo } from 'react';
import {
  ancestorFieldKey,
  listSystemFieldLabel,
  listsStrings,
  type FolderListItem,
} from '@nodus/contracts';

import { useNodeKinds } from '../api/node-kinds.js';
import { useProjectStructure } from '../api/project-structure.js';
import { useCustomFieldFilterDefs } from '../custom-fields/filter-defs.js';
import { customFieldValuesOf, useCustomFieldDefinitions } from '../custom-fields/queries.js';
import { useFolderIndicatorFilterDefs } from '../views/folder-indicator-filter-defs.js';
import type { FilterFieldDef } from '../views/list-filters.js';

/**
 * Определения фильтров, показателей и видов предков для закреплённой вкладки списка папок (#469).
 */
export function useCardFolderListMeta(enabled: boolean, projectId: string | null) {
  const { data: nodeKinds } = useNodeKinds();
  const { data: structure } = useProjectStructure(enabled ? (projectId ?? undefined) : undefined);
  const { data: taskDefs } = useCustomFieldDefinitions('task');
  const { data: regDefs } = useCustomFieldDefinitions('registry');
  const fieldDefs = useCustomFieldFilterDefs('node', customFieldValuesOf);
  const indicatorDefs = useFolderIndicatorFilterDefs();

  const folderIndicators = useMemo(
    () => (enabled ? (nodeKinds ?? []).flatMap((k) => k.indicators ?? []) : undefined),
    [enabled, nodeKinds],
  );
  const ancestorKindIds = useMemo(
    () =>
      enabled
        ? new Set((nodeKinds ?? []).filter((k) => k.archivedAt === null).map((k) => k.id))
        : undefined,
    [enabled, nodeKinds],
  );
  const indicatorCfDefs = useMemo(
    () => [...(taskDefs ?? []), ...(regDefs ?? [])],
    [taskDefs, regDefs],
  );

  const filterDefs = useMemo<FilterFieldDef<FolderListItem>[]>(() => {
    const activeKinds = (nodeKinds ?? []).filter((k) => k.archivedAt === null);
    const kindAndAncestors: FilterFieldDef<FolderListItem>[] = [];
    if (activeKinds.length > 0) {
      kindAndAncestors.push({
        id: 'kind',
        label: listSystemFieldLabel('folder', 'kind'),
        type: 'select',
        options: activeKinds.map((k) => ({ value: k.id, label: k.name })),
        match: (item, value) => typeof value !== 'string' || item.kindId === value,
      });
    }
    const nodesByKind = new Map<string, { value: string; label: string }[]>();
    for (const node of structure?.nodes ?? []) {
      const list = nodesByKind.get(node.kindId) ?? [];
      list.push({ value: node.id, label: node.name });
      nodesByKind.set(node.kindId, list);
    }
    for (const kind of activeKinds) {
      const options = nodesByKind.get(kind.id);
      if (!options || options.length === 0) continue;
      kindAndAncestors.push({
        id: ancestorFieldKey(kind.id),
        label: `${listsStrings.panel.ancestorFieldPrefix}${kind.name}`,
        type: 'select',
        options,
        match: (item, value) =>
          typeof value !== 'string' || item.ancestors?.[kind.id]?.id === value,
      });
    }
    return [...kindAndAncestors, ...indicatorDefs, ...fieldDefs];
  }, [nodeKinds, structure, indicatorDefs, fieldDefs]);

  return { nodeKinds, folderIndicators, ancestorKindIds, indicatorCfDefs, filterDefs };
}
