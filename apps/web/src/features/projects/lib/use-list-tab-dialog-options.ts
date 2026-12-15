import { useMemo, useState } from 'react';
import { FolderTree, ListTodo, Mail } from 'lucide-react';
import { ui, type ListEntity } from '@nodus/contracts';

import { useNodeKinds } from '../../../shared/api/node-kinds.js';
import { useCustomFieldDefinitions } from '../../../shared/custom-fields/queries.js';
import type { FilterState, FilterValue } from '../../../shared/views/list-filters.js';
import { listEntityToCustomFieldModule } from '../../../shared/views/list-ext/list-ext-query.js';
import {
  filledFieldOptions,
  groupFieldOptions,
  numericFieldOptions,
} from '../../../shared/views/list-ext/list-field-options.js';
import type { FilterPreset } from '../../../shared/views/use-list-toolbar.js';

/**
 * Опции и эфемерное состояние фильтров окна создания/правки вкладки-списка проекта (#435, #469).
 */

/** Варианты выбора сущности новой вкладки-списка. */
export const LIST_TAB_ENTITY_CHOICES: {
  entity: ListEntity;
  label: string;
  icon: typeof ListTodo;
}[] = [
  { entity: 'task', label: ui.lists.tabs.entityTask, icon: ListTodo },
  { entity: 'letter', label: ui.lists.tabs.entityLetter, icon: Mail },
  { entity: 'folder', label: ui.lists.tabs.entityFolder, icon: FolderTree },
];

/** Сеансовый (не persisted) набор фильтров диалога: та же форма, что у ListToolbarState. */
export function useEphemeralFilters() {
  const [filters, setFilters] = useState<FilterState>({});
  const setFilter = (id: string, value: FilterValue) => {
    setFilters((prev) => {
      const next = { ...prev };
      if (value === undefined || value === '') delete next[id];
      else next[id] = value;
      return next;
    });
  };
  return {
    toolbar: {
      query: '',
      setQuery: () => undefined,
      filters,
      setFilter,
      setFilters: (state: FilterState) => setFilters({ ...state }),
      resetAll: () => setFilters({}),
      presets: [] as FilterPreset[],
      pinnedId: undefined,
      savePreset: () => undefined,
      deletePreset: () => undefined,
      togglePin: () => undefined,
    },
    filters,
  };
}

/** Определения атрибутов, показателей, предков и вариантов группировки/итогов для выбранной сущности. */
export function useListTabDialogOptions(entity: ListEntity) {
  const { data: definitions } = useCustomFieldDefinitions(listEntityToCustomFieldModule(entity));
  const definitionList = useMemo(() => definitions ?? [], [definitions]);
  const { data: nodeKinds } = useNodeKinds();
  const { data: taskDefsForInd } = useCustomFieldDefinitions('task');
  const { data: regDefsForInd } = useCustomFieldDefinitions('registry');

  const folderIndicators = useMemo(
    () =>
      entity === 'folder' && nodeKinds ? nodeKinds.flatMap((k) => k.indicators ?? []) : undefined,
    [entity, nodeKinds],
  );
  const ancestorKindIds = useMemo(
    () =>
      entity === 'folder' && nodeKinds
        ? new Set(nodeKinds.filter((k) => k.archivedAt === null).map((k) => k.id))
        : undefined,
    [entity, nodeKinds],
  );
  const indicatorCfDefs = useMemo(
    () => [...(taskDefsForInd ?? []), ...(regDefsForInd ?? [])],
    [taskDefsForInd, regDefsForInd],
  );
  const groupFields = useMemo(
    () => groupFieldOptions(entity, definitionList, folderIndicators, nodeKinds),
    [entity, definitionList, folderIndicators, nodeKinds],
  );
  const numericFields = useMemo(
    () => numericFieldOptions(entity, definitionList, folderIndicators),
    [entity, definitionList, folderIndicators],
  );
  const filledFields = useMemo(
    () => filledFieldOptions(entity, definitionList, folderIndicators, nodeKinds),
    [entity, definitionList, folderIndicators, nodeKinds],
  );
  const ready = definitions !== undefined && (entity !== 'folder' || nodeKinds !== undefined);

  return {
    ready,
    definitionList,
    folderIndicators,
    ancestorKindIds,
    indicatorCfDefs,
    groupFields,
    numericFields,
    filledFields,
  };
}
