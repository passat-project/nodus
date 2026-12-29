import { useMemo } from 'react';
import type { FolderListItem, LetterListItem, TaskListItem, ViewSort } from '@nodus/contracts';
import { listsStrings } from '@nodus/contracts';

import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import type { ScopedTaskFilterParams } from '../../../shared/card-tabs/card-saved-view-queries.js';
import { letterRows, useLettersInfinite } from '../../../shared/api/letters-list.js';
import {
  customFieldValuesOf,
  useCustomFieldDefinitions,
} from '../../../shared/custom-fields/queries.js';
import { useCustomFieldFilterDefs } from '../../../shared/custom-fields/filter-defs.js';
import { DataTable } from '../../../shared/views/data-table.js';
import {
  collectAncestorRowNames,
  collectTaskFolderRowNames,
} from '../../../shared/views/folder-ancestor-helpers.js';
import { useFolderTableFields } from '../../../shared/views/folder-table-fields.js';
import { useFolderIndicatorFilterDefs } from '../../../shared/views/folder-indicator-filter-defs.js';
import type { ActiveListFilter, FilterState } from '../../../shared/views/list-filters.js';
import {
  folderRowValue,
  letterRowValue,
  taskRowValue,
} from '../../../shared/views/list-ext/list-field-values.js';
import {
  listFieldOfColumn,
  sortableListFieldOfColumn,
  type ListExtParams,
} from '../../../shared/views/list-ext/list-ext-query.js';
import { useListExt } from '../../../shared/views/list-ext/use-list-ext.js';
import { useGroupKeyLabeler } from '../../../shared/views/list-ext/use-list-lookups.js';
import { useLetterTableFields } from '../../../shared/views/letter-table-fields.js';
import { useLetterFilterDefs } from '../../../shared/views/use-letter-filter-defs.js';
import { useTaskFilterDefs } from '../../../shared/views/task-filter-fields.js';
import { useTaskTableFields } from '../../../shared/views/task-table-fields.js';
import { useFilteredList } from '../../../shared/views/use-list-toolbar.js';
import { useProjectStructure } from '../../../shared/api/project-structure.js';
import { useProjectTaskPages } from '../api/projects-api.js';
import { useProjectFolderPages } from '../api/project-folders-api.js';

/** Таблицы вкладки-списка проекта (#435; вынесены из project-view-tab.tsx
 *  — I5): задачи, письма и папки одной рамкой, тулбар и применение вида —
 *  во вкладке. */

/** Общие пропсы таблиц вкладки. */
interface ViewTableProps {
  projectId: string;
  search?: string;
  extParams: ListExtParams;
  viewKey: string;
  serverSort: ViewSort | null;
  ext: ReturnType<typeof useListExt>;
  /** Поля фильтра, не переведённые в предикаты (клиентский остаток). */
  clientDefs: readonly { id: string }[];
  filterState: FilterState;
}

export function ProjectViewTasksTable({
  projectId,
  search,
  extParams,
  taskFilter,
  viewKey,
  serverSort,
  ext,
  clientDefs,
  filterState,
}: ViewTableProps & { taskFilter?: ScopedTaskFilterParams }) {
  const query = useProjectTaskPages(projectId, search, extParams, taskFilter);
  const items = useMemo(() => query.data?.pages.flatMap((page) => page.items) ?? [], [query.data]);
  const defs = useTaskFilterDefs({ projectVisible: false });
  const filter = useMemo<ActiveListFilter<TaskListItem>>(
    () => ({
      defs: defs.filter((d) => clientDefs.some((c) => c.id === d.id)),
      state: filterState,
      query: '',
    }),
    [defs, clientDefs, filterState],
  );
  const rows = useFilteredList(items, filter);
  const openCard = useOpenCard();
  const fields = useTaskTableFields({ projectVisible: false });
  const { data: definitions } = useCustomFieldDefinitions('task');
  const { data: structure } = useProjectStructure(projectId);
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
        openCard({ kind: 'task', id: task.id }, rowEl.getBoundingClientRect())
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

export function ProjectViewLettersTable({
  projectId,
  search,
  extParams,
  viewKey,
  serverSort,
  ext,
  clientDefs,
  filterState,
}: ViewTableProps) {
  // Рамка проекта (#435): сервер — `?projectId=` в `GET /letters` держит
  // строки и группы/итоги по всей выборке проекта, запросом не снимается.
  const query = useLettersInfinite(
    null,
    { projectId, search: search || undefined },
    { ext: extParams },
  );
  const serverRows = useMemo(() => letterRows(query.data), [query.data]);
  const defs = useLetterFilterDefs({ projectVisible: false });
  const filter = useMemo<ActiveListFilter<LetterListItem>>(
    () => ({
      defs: defs.filter((d) => clientDefs.some((c) => c.id === d.id)),
      state: filterState,
      query: '',
    }),
    [defs, clientDefs, filterState],
  );
  const rows = useFilteredList(serverRows, filter);
  const openCard = useOpenCard();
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
        openCard({ kind: 'letter', id: letter.id }, rowEl.getBoundingClientRect())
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

export function ProjectViewFoldersTable({
  projectId,
  extParams,
  viewKey,
  serverSort,
  ext,
  clientDefs,
  filterState,
}: ViewTableProps) {
  const query = useProjectFolderPages(projectId, extParams);
  const items = useMemo(() => query.data?.pages.flatMap((page) => page.items) ?? [], [query.data]);
  const fieldDefs = useCustomFieldFilterDefs('node', customFieldValuesOf);
  const indicatorDefs = useFolderIndicatorFilterDefs();
  const defs = useMemo(() => [...indicatorDefs, ...fieldDefs], [indicatorDefs, fieldDefs]);
  const filter = useMemo<ActiveListFilter<FolderListItem>>(
    () => ({
      defs: defs.filter((d) => clientDefs.some((c) => c.id === d.id)),
      state: filterState,
      query: '',
    }),
    [defs, clientDefs, filterState],
  );
  const rows = useFilteredList(items, filter);
  const fields = useFolderTableFields();
  const { data: definitions } = useCustomFieldDefinitions('node');
  const { data: structure } = useProjectStructure(projectId);
  /** Имена родительских папок проекта для заголовков групп `ancestor.<kindId>` (#469). */
  const ancestorRowNames = useMemo(
    () => collectAncestorRowNames(structure?.nodes, items),
    [structure?.nodes, items],
  );
  const labeler = useGroupKeyLabeler('folder', definitions, { rowNames: ancestorRowNames });
  // Папка без карточки-слайдера: свойства живут в дереве структуры — клик по
  // строке вкладки-списка ничего не открывает (список читает папки).
  const noopOpen = () => undefined;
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
      onOpenRow={noopOpen}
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
