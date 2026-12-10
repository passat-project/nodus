import { useMemo } from 'react';

import { useNodeKinds } from '../api/node-kinds.js';
import { useProjectStructure } from '../api/project-structure.js';
import { useCustomFieldFilterDefs } from '../custom-fields/filter-defs.js';
import { customFieldValuesOf, useCustomFieldDefinitions } from '../custom-fields/queries.js';
import { buildFolderKindAndAncestorFilterDefs } from '../views/folder-ancestor-helpers.js';
import { useFolderIndicatorFilterDefs } from '../views/folder-indicator-filter-defs.js';

/**
 * Определения фильтров, показателей и видов предков для закреплённой вкладки списка папок (#469).
 * Пока `nodeKinds` не загрузились, `folderIndicators` и `ancestorKindIds` остаются `undefined`,
 * чтобы `sanitizeSavedViewExt` не вырезал `group`/`totals` на первом рендере.
 */
export function useCardFolderListMeta(enabled: boolean, projectId: string | null) {
  const { data: nodeKinds } = useNodeKinds();
  const { data: structure } = useProjectStructure(enabled ? (projectId ?? undefined) : undefined);
  const { data: taskDefs } = useCustomFieldDefinitions('task');
  const { data: regDefs } = useCustomFieldDefinitions('registry');
  const fieldDefs = useCustomFieldFilterDefs('node', customFieldValuesOf);
  const indicatorDefs = useFolderIndicatorFilterDefs();

  const folderIndicators = useMemo(
    () => (enabled && nodeKinds ? nodeKinds.flatMap((k) => k.indicators ?? []) : undefined),
    [enabled, nodeKinds],
  );
  const ancestorKindIds = useMemo(
    () =>
      enabled && nodeKinds
        ? new Set(nodeKinds.filter((k) => k.archivedAt === null).map((k) => k.id))
        : undefined,
    [enabled, nodeKinds],
  );
  const indicatorCfDefs = useMemo(
    () => [...(taskDefs ?? []), ...(regDefs ?? [])],
    [taskDefs, regDefs],
  );

  const filterDefs = useMemo(
    () => [
      ...buildFolderKindAndAncestorFilterDefs(nodeKinds, structure?.nodes),
      ...indicatorDefs,
      ...fieldDefs,
    ],
    [nodeKinds, structure?.nodes, indicatorDefs, fieldDefs],
  );

  return { nodeKinds, folderIndicators, ancestorKindIds, indicatorCfDefs, filterDefs };
}
