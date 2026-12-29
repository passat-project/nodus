import { useMemo } from 'react';
import {
  listsStrings,
  type FolderListItem,
  type LetterListItem,
  type TaskListItem,
  type ViewSort,
} from '@nodus/contracts';

import { letterRows, useLettersInfinite } from '../api/letters-list.js';
import { useProjectStructure } from '../api/project-structure.js';
import { useCustomFieldFilterDefs } from '../custom-fields/filter-defs.js';
import { customFieldValuesOf, useCustomFieldDefinitions } from '../custom-fields/queries.js';
import { openCardViaBridge } from '../lib/card-bridge.js';
import { DataTable } from '../views/data-table.js';
import {
  collectAncestorRowNames,
  collectTaskFolderRowNames,
} from '../views/folder-ancestor-helpers.js';
import { useFolderTableFields } from '../views/folder-table-fields.js';
import { useLetterFilterDefs } from '../views/use-letter-filter-defs.js';
import { useLetterTableFields } from '../views/letter-table-fields.js';
import {
  listFieldOfColumn,
  sortableListFieldOfColumn,
  type ListExtParams,
} from '../views/list-ext/list-ext-query.js';
import {
  folderRowValue,
  letterRowValue,
  taskRowValue,
} from '../views/list-ext/list-field-values.js';
import { useListExt } from '../views/list-ext/use-list-ext.js';
import { useGroupKeyLabeler } from '../views/list-ext/use-list-lookups.js';
import type { FilterState } from '../views/list-filters.js';
import { useTaskFilterDefs } from '../views/task-filter-fields.js';
import { useTaskTableFields } from '../views/task-table-fields.js';
import { useFilteredList } from '../views/use-list-toolbar.js';
import {
  useScopedFolderPages,
  useScopedTaskPages,
  type ScopedTaskFilterParams,
} from './card-saved-view-queries.js';

/** Общие пропсы таблиц вкладки «Сохранённый список» в принудительной рамке (#637). */
export interface ScopedViewTableProps {
  projectId: string | null;
  nodeId?: string | null;
  search?: string;
  extParams: ListExtParams;
  taskFilter?: ScopedTaskFilterParams;
  viewKey: string;
  serverSort: ViewSort | null;
  ext: ReturnType<typeof useListExt>;
  clientDefs: readonly { id: string }[];
  filterState: FilterState;
}

/** Таблица задач внутри принудительной рамки проекта и/или папки. */
export function ScopedTasksTable({
  projectId,
  nodeId,
  search,
  extParams,
  taskFilter,
  viewKey,
  serverSort,
  ext,
  clientDefs,
  filterState,
}: ScopedViewTableProps) {
  const query = useScopedTaskPages({ projectId, nodeId }, search, extParams, taskFilter);
  const items = useMemo(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data]);
  const defs = useTaskFilterDefs({ projectVisible: false });
  const rows = useFilteredList<TaskListItem>(items, {
    defs: defs.filter((d) => clientDefs.some((c) => c.id === d.id)),
    state: filterState,
    query: '',
  });
  const fields = useTaskTableFields({ projectVisible: false });
  const { data: definitions } = useCustomFieldDefinitions('task');
  const { data: structure } = useProjectStructure(projectId ?? undefined);
  const folderRowNames = useMemo(
    () => collectTaskFolderRowNames(structure?.nodes),
    [structure?.nodes],
  );
  const labeler = useGroupKeyLabeler('task', definitions, { rowNames: folderRowNames });

  return (
    <DataTable
      viewKey={viewKey}
      selectable={false}
      defs={fields}
      rows={rows}
      rowKey={(task) => task.id}
      isLoading={query.isLoading}
      hasNextPage={query.hasNextPage}
      isFetchingNextPage={query.isFetchingNextPage}
      onLoadMore={() => void query.fetchNextPage()}
      onOpenRow={(task, rowEl) =>
        openCardViaBridge({ kind: 'task', id: task.id }, rowEl.getBoundingClientRect())
      }
      ext={{
        serverSort,
        onServerSortCycle: (fieldId) =>
          ext.cycleColumnSort(fieldId, (id) => sortableListFieldOfColumn(id, 'task')),
        isServerSortable: (field: { id: string }) =>
          sortableListFieldOfColumn(field.id, 'task') !== null,
        groups: extParams.group
          ? {
              buckets: query.data?.pages[0]?.groups ?? [],
              keyOf: (task) => taskRowValue(task, extParams.group!.field, definitions),
              labelOf: (key) => labeler(extParams.group!.field, key),
            }
          : undefined,
        totals:
          extParams.totals.length > 0
            ? { values: query.data?.pages[0]?.totals ?? [], defs: extParams.totals }
            : undefined,
      }}
    />
  );
}

/** Таблица писем внутри принудительной рамки проекта. */
export function ScopedLettersTable({
  projectId,
  search,
  extParams,
  viewKey,
  serverSort,
  ext,
  clientDefs,
  filterState,
}: ScopedViewTableProps) {
  const query = useLettersInfinite(
    null,
    { projectId: projectId ?? undefined, search: search || undefined },
    { ext: extParams, enabled: Boolean(projectId) },
  );
  const serverRows = useMemo(() => letterRows(query.data), [query.data]);
  const defs = useLetterFilterDefs({ projectVisible: !projectId });
  const rows = useFilteredList<LetterListItem>(serverRows, {
    defs: defs.filter((d) => clientDefs.some((c) => c.id === d.id)),
    state: filterState,
    query: '',
  });
  const fields = useLetterTableFields({});
  const { data: definitions } = useCustomFieldDefinitions('letter');
  const labeler = useGroupKeyLabeler('letter', definitions);

  return (
    <DataTable
      viewKey={viewKey}
      selectable={false}
      defs={fields}
      rows={rows}
      rowKey={(letter) => letter.id}
      isLoading={query.isLoading}
      hasNextPage={query.hasNextPage}
      isFetchingNextPage={query.isFetchingNextPage}
      onLoadMore={() => void query.fetchNextPage()}
      onOpenRow={(letter, rowEl) =>
        openCardViaBridge({ kind: 'letter', id: letter.id }, rowEl.getBoundingClientRect())
      }
      ext={{
        serverSort,
        onServerSortCycle: (fieldId) =>
          ext.cycleColumnSort(fieldId, (id) => listFieldOfColumn(id, 'letter')),
        isServerSortable: (field: { id: string }) => listFieldOfColumn(field.id, 'letter') !== null,
        groups: extParams.group
          ? {
              buckets: query.data?.pages[0]?.groups ?? [],
              keyOf: (letter) => letterRowValue(letter, extParams.group!.field, definitions),
              labelOf: (key) => labeler(extParams.group!.field, key),
            }
          : undefined,
        totals:
          extParams.totals.length > 0
            ? { values: query.data?.pages[0]?.totals ?? [], defs: extParams.totals }
            : undefined,
      }}
    />
  );
}

/** Таблица папок внутри принудительной рамки проекта. */
export function ScopedFoldersTable({
  projectId,
  extParams,
  viewKey,
  serverSort,
  ext,
  clientDefs,
  filterState,
}: ScopedViewTableProps) {
  const query = useScopedFolderPages(projectId, extParams);
  const items = useMemo(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data]);
  const defs = useCustomFieldFilterDefs('node', customFieldValuesOf);
  const rows = useFilteredList<FolderListItem>(items, {
    defs: defs.filter((d) => clientDefs.some((c) => c.id === d.id)),
    state: filterState,
    query: '',
  });
  const fields = useFolderTableFields();
  const { data: definitions } = useCustomFieldDefinitions('node');
  const { data: structure } = useProjectStructure(projectId ?? undefined);
  /** Имена родительских папок проекта для заголовков групп `ancestor.<kindId>` (#469). */
  const ancestorRowNames = useMemo(
    () => collectAncestorRowNames(structure?.nodes, items),
    [structure?.nodes, items],
  );
  const labeler = useGroupKeyLabeler('folder', definitions, { rowNames: ancestorRowNames });

  return (
    <DataTable
      viewKey={viewKey}
      selectable={false}
      defs={fields}
      rows={rows}
      rowKey={(folder) => folder.id}
      isLoading={query.isLoading}
      hasNextPage={query.hasNextPage}
      isFetchingNextPage={query.isFetchingNextPage}
      onLoadMore={() => void query.fetchNextPage()}
      onOpenRow={() => undefined}
      emptyTitle={listsStrings.panel.folderListEmptyTitle}
      emptyDescription={listsStrings.panel.folderListEmptyHint}
      label={listsStrings.listEntityLabels.folder}
      ext={{
        serverSort,
        onServerSortCycle: (fieldId) =>
          ext.cycleColumnSort(fieldId, (id) => listFieldOfColumn(id, 'folder')),
        isServerSortable: (field: { id: string }) => listFieldOfColumn(field.id, 'folder') !== null,
        groups: extParams.group
          ? {
              buckets: query.data?.pages[0]?.groups ?? [],
              keyOf: (folder) => folderRowValue(folder, extParams.group!.field, definitions),
              labelOf: (key) => labeler(extParams.group!.field, key),
            }
          : undefined,
        totals:
          extParams.totals.length > 0
            ? { values: query.data?.pages[0]?.totals ?? [], defs: extParams.totals }
            : undefined,
      }}
    />
  );
}
