import { useMemo } from 'react';
import type { LetterListItem, ListEntity } from '@nodus/contracts';

import { customFieldValuesOf } from '../../../shared/custom-fields/queries.js';
import { useCustomFieldFilterDefs } from '../../../shared/custom-fields/filter-defs.js';
import { useFolderIndicatorFilterDefs } from '../../../shared/views/folder-indicator-filter-defs.js';
import { useLetterFilterDefs } from '../../../shared/views/letter-filter-fields.js';
import { useTaskFilterDefs } from '../../../shared/views/task-filter-fields.js';

/** Реестры полей фильтра вкладок-списков проекта (#435, #865): рамка проекта —
 *  без «Проекта» в полях; папки — атрибуты вида папки и показатели (`ind.*`). */
export function useFilterDefsOfEntity(entity: ListEntity) {
  const taskDefs = useTaskFilterDefs({ projectVisible: false });
  const letterDefs = useLetterFilterDefs([] as LetterListItem[], {});
  const folderFieldDefs = useCustomFieldFilterDefs('node', customFieldValuesOf);
  const folderIndicatorDefs = useFolderIndicatorFilterDefs();
  const folderDefs = useMemo(
    () => [...folderIndicatorDefs, ...folderFieldDefs],
    [folderIndicatorDefs, folderFieldDefs],
  );
  return entity === 'task' ? taskDefs : entity === 'letter' ? letterDefs : folderDefs;
}
