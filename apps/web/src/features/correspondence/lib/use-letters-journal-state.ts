import { useMemo } from 'react';
import type { LetterBox, LetterListItem, ViewSort } from '@nodus/contracts';

import { letterRows, useLettersInfinite } from '../../../shared/api/letters-list.js';
import { useCustomFieldDefinitions } from '../../../shared/custom-fields/queries.js';
import { useDebouncedValue } from '../../../shared/lib/use-debounced-value.js';
import { useLetterTableFields } from '../../../shared/views/letter-table-fields.js';
import type { ActiveListFilter } from '../../../shared/views/list-filters.js';
import {
  groupFieldOptions,
  numericFieldOptions,
} from '../../../shared/views/list-ext/list-field-options.js';
import type { ListExtParams } from '../../../shared/views/list-ext/list-ext-query.js';
import { useListExt } from '../../../shared/views/list-ext/use-list-ext.js';
import { useGroupKeyLabeler } from '../../../shared/views/list-ext/use-list-lookups.js';
import { useFilterWorkspace } from '../../../shared/views/use-filter-workspace.js';
import {
  LETTER_DEFAULT_VISIBLE_FIELDS,
  LETTER_EXCLUDE_FROM_SERVER_TREE,
  useLetterFilterDefs,
} from '../../../shared/views/use-letter-filter-defs.js';
import { useFilteredList } from '../../../shared/views/use-list-toolbar.js';
import { useLetterTypes } from '../api/letters-queries.js';
import {
  buildLetterGroupNames,
  columnIdOfServerField,
  createLetterColumnsBridge,
  extractLetterJournalExtras,
  letterJournalPresets,
  visibleLetterColumnsOf,
} from './letter-journal-query.js';

/**
 * Состояние журнала писем (#465, #1319): рабочее пространство универсальных
 * фильтров `useFilterWorkspace` (`letters.<box>`), серверный запрос курсором с
 * `filterTree`/`viewId`, группировка/итоги/сортировка и словари заголовков групп.
 */
export function useLettersJournalState(box: LetterBox, isMobile: boolean) {
  const viewKey = `letters.${box}`;
  const builtinPresets = useMemo(() => letterJournalPresets(box), [box]);
  const ext = useListExt();
  const { data: definitions } = useCustomFieldDefinitions('letter');
  const definitionList = useMemo(() => definitions ?? [], [definitions]);
  const { data: letterTypes } = useLetterTypes();
  const typeGlyphs = useMemo(
    () => new Map((letterTypes ?? []).map((t) => [t.id, { icon: t.icon, name: t.name }] as const)),
    [letterTypes],
  );
  const defs = useLetterFilterDefs({ box });
  const baseFields = useLetterTableFields({ box, typeGlyphs });
  const columnsBridge = useMemo(
    () => (isMobile ? undefined : createLetterColumnsBridge(viewKey, baseFields)),
    [baseFields, isMobile, viewKey],
  );
  const extBridge = useMemo(
    () =>
      !isMobile
        ? {
            applyViewExt: ext.applyViewExt,
            resetExt: ext.reset,
            getExtSnapshot: () => ({
              sort: ext.sort,
              group: ext.group,
              totals: ext.totals,
              columns: visibleLetterColumnsOf(baseFields),
            }),
          }
        : undefined,
    [baseFields, ext.applyViewExt, ext.group, ext.reset, ext.sort, ext.totals, isMobile],
  );
  const toolbar = useFilterWorkspace({
    viewKey,
    entity: 'letter',
    defs,
    builtinPresets,
    defaultVisibleFields: LETTER_DEFAULT_VISIBLE_FIELDS,
    excludeFromServerTree: LETTER_EXCLUDE_FROM_SERVER_TREE,
    columnsBridge,
    extBridge,
  });
  const search = useDebouncedValue(toolbar.query.trim(), 250);
  const showClosedReason = box === 'new' && toolbar.filters.preset === 'closed_unregistered';
  const fields = useLetterTableFields({ box, typeGlyphs, showClosedReason });

  const { server: journalFilters, serverFieldIds } = useMemo(
    () => extractLetterJournalExtras(toolbar.filters),
    [toolbar.filters],
  );
  const serverFilters = useMemo(
    () => ({ ...journalFilters, ...(search ? { search } : {}) }),
    [journalFilters, search],
  );
  const extParams = useMemo<ListExtParams>(
    () => ({
      ...ext.params,
      filter: [],
      filterTree: toolbar.serverFilter.filterTree,
      viewId: toolbar.serverFilter.viewId,
    }),
    [ext.params, toolbar.serverFilter],
  );

  const activeQuery = useLettersInfinite(box, serverFilters, { ext: extParams });
  const serverRows = useMemo(() => letterRows(activeQuery.data), [activeQuery.data]);
  const clientDefs = useMemo(
    () =>
      defs.filter(
        (def) => LETTER_EXCLUDE_FROM_SERVER_TREE.has(def.id) && !serverFieldIds.has(def.id),
      ),
    [defs, serverFieldIds],
  );
  const filter = useMemo<ActiveListFilter<LetterListItem>>(
    () => ({ defs: clientDefs, state: toolbar.filters, query: '' }),
    [clientDefs, toolbar.filters],
  );
  const rows = useFilteredList(serverRows, filter);

  const groupRowNames = useMemo(
    () => buildLetterGroupNames(serverRows, letterTypes),
    [serverRows, letterTypes],
  );
  const labeler = useGroupKeyLabeler('letter', definitions, { rowNames: groupRowNames });
  const groupFields = useMemo(() => groupFieldOptions('letter', definitionList), [definitionList]);
  const numericFields = useMemo(
    () => numericFieldOptions('letter', definitionList),
    [definitionList],
  );
  const serverSort: ViewSort | null = ext.sort[0]
    ? { field: columnIdOfServerField(ext.sort[0].field), dir: ext.sort[0].dir }
    : null;
  const hasActiveServerFilter =
    Boolean(search) ||
    Object.keys(journalFilters).length > 0 ||
    Boolean(toolbar.serverFilter.filterTree) ||
    Boolean(toolbar.serverFilter.viewId);
  const canCreateOutgoing = useMemo(
    () =>
      (letterTypes ?? []).some((item) => item.direction === 'outgoing' && item.viewer.canCreate),
    [letterTypes],
  );

  return {
    viewKey,
    builtinPresets,
    ext,
    definitions,
    defs,
    toolbar,
    fields,
    serverFilters,
    activeQuery,
    rows,
    labeler,
    groupFields,
    numericFields,
    serverSort,
    failed: activeQuery.isError && !activeQuery.data,
    pristine: activeQuery.isSuccess && rows.length === 0 && !hasActiveServerFilter,
    canCreateOutgoing,
    countLabel: activeQuery.isSuccess
      ? `${rows.length}${activeQuery.hasNextPage ? '+' : ''}`
      : undefined,
  };
}
