import { useMemo } from 'react';
import {
  ancestorFieldKey,
  listSystemFieldLabel,
  listsStrings,
  type FolderListItem,
  type LetterListItem,
  type ListEntity,
} from '@nodus/contracts';

import { useNodeKinds } from '../../../shared/api/node-kinds.js';
import { useProjectStructure } from '../../../shared/api/project-structure.js';
import { customFieldValuesOf } from '../../../shared/custom-fields/queries.js';
import { useCustomFieldFilterDefs } from '../../../shared/custom-fields/filter-defs.js';
import { useFolderIndicatorFilterDefs } from '../../../shared/views/folder-indicator-filter-defs.js';
import { useLetterFilterDefs } from '../../../shared/views/letter-filter-fields.js';
import type { FilterFieldDef } from '../../../shared/views/list-filters.js';
import { useTaskFilterDefs } from '../../../shared/views/task-filter-fields.js';

/** Реестры полей фильтра вкладок-списков проекта (#435, #865, #469): рамка проекта —
 *  без «Проекта» в полях; папки — вид папки, ближайшие родительские папки
 *  (`ancestor.<kindId>`), показатели (`ind.*`) и атрибуты вида папки. */
export function useFilterDefsOfEntity(entity: ListEntity, projectId?: string) {
  const taskDefs = useTaskFilterDefs({ projectVisible: false });
  const letterDefs = useLetterFilterDefs([] as LetterListItem[], {});
  const folderFieldDefs = useCustomFieldFilterDefs('node', customFieldValuesOf);
  const folderIndicatorDefs = useFolderIndicatorFilterDefs();
  const { data: nodeKinds } = useNodeKinds();
  const { data: structure } = useProjectStructure(entity === 'folder' ? projectId : undefined);

  const folderKindAndAncestorDefs = useMemo<FilterFieldDef<FolderListItem>[]>(() => {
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
    for (const node of structure?.nodes ?? []) {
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
        match: (item, value) =>
          typeof value !== 'string' || item.ancestors?.[kind.id]?.id === value,
      });
    }
    return result;
  }, [nodeKinds, structure]);

  const folderDefs = useMemo(
    () => [...folderKindAndAncestorDefs, ...folderIndicatorDefs, ...folderFieldDefs],
    [folderKindAndAncestorDefs, folderIndicatorDefs, folderFieldDefs],
  );
  return entity === 'task' ? taskDefs : entity === 'letter' ? letterDefs : folderDefs;
}
