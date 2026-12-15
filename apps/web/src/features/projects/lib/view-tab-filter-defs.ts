import { useMemo } from 'react';
import type { ListEntity } from '@nodus/contracts';

import { useNodeKinds } from '../../../shared/api/node-kinds.js';
import { useProjectStructure } from '../../../shared/api/project-structure.js';
import { customFieldValuesOf } from '../../../shared/custom-fields/queries.js';
import { useCustomFieldFilterDefs } from '../../../shared/custom-fields/filter-defs.js';
import { buildFolderKindAndAncestorFilterDefs } from '../../../shared/views/folder-ancestor-helpers.js';
import { useFolderIndicatorFilterDefs } from '../../../shared/views/folder-indicator-filter-defs.js';
import { useLetterFilterDefs } from '../../../shared/views/use-letter-filter-defs.js';
import { useTaskFilterDefs } from '../../../shared/views/task-filter-fields.js';

/** Реестры полей фильтра вкладок-списков проекта (#435, #865, #469): рамка проекта —
 *  без «Проекта» в полях; папки — вид папки, ближайшие родительские папки
 *  (`ancestor.<kindId>`), показатели (`ind.*`) и атрибуты вида папки. */
export function useFilterDefsOfEntity(entity: ListEntity, projectId?: string) {
  const taskDefs = useTaskFilterDefs({ projectVisible: false });
  const letterDefs = useLetterFilterDefs({
    projectVisible: false,
    enabled: entity === 'letter',
  });
  const folderFieldDefs = useCustomFieldFilterDefs('node', customFieldValuesOf);
  const folderIndicatorDefs = useFolderIndicatorFilterDefs();
  const { data: nodeKinds } = useNodeKinds();
  const { data: structure } = useProjectStructure(entity === 'folder' ? projectId : undefined);

  const folderDefs = useMemo(
    () => [
      ...buildFolderKindAndAncestorFilterDefs(nodeKinds, structure?.nodes),
      ...folderIndicatorDefs,
      ...folderFieldDefs,
    ],
    [nodeKinds, structure?.nodes, folderIndicatorDefs, folderFieldDefs],
  );
  return entity === 'task' ? taskDefs : entity === 'letter' ? letterDefs : folderDefs;
}
