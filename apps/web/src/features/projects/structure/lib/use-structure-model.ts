import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import type {
  CustomFieldDefinition,
  CustomFieldRef,
  CustomFieldValues,
  NodeKind,
  ProjectNode,
} from '@nodus/contracts';

import { useCustomFieldFilterDefs } from '../../../../shared/custom-fields/filter-defs.js';
import { attributeRefs } from '../../../../shared/views/attribute-fields.js';
import { useFilterWorkspace } from '../../../../shared/views/use-filter-workspace.js';
import { useRowSelection } from '../../../../shared/views/use-row-selection.js';
import { useViewFields } from '../../../../shared/views/use-view-fields.js';
import { createViewStoreColumnsBridge } from '../../../../shared/views/view-store-columns-bridge.js';
import { useProjectTaskPages } from '../../api/projects-api.js';
import { useProjectStructure } from '../api/structure-api.js';
import { STRUCTURE_VIEW_KEY, useStructureFields } from './structure-fields.js';
import {
  buildStructureRows,
  filterStructureRows,
  filterVisibleRows,
  type StructureNoNodeRow,
  type StructureNodeRow,
  type StructureRow,
  type StructureTaskRow,
} from './structure-tree.js';
const EMPTY_COLLAPSED: ReadonlySet<string> = new Set();

const rowKey = (row: StructureNodeRow | StructureTaskRow): string =>
  row.kind === 'node' ? `n:${row.node.id}` : `t:${row.task.id}`;

/** Значения атрибутов папки для фильтров: стабильная ссылка для memo. */
function nodeValuesOf(node: ProjectNode): CustomFieldValues {
  return node.customFields ?? {};
}

/** Состояние и производные данные вкладки «Структура»: дерево, поиск,
 *  сворачивание, колонки, выбор строк. Вынесено из компонента (I5) —
 *  вкладка остаётся про действия и композицию. */
export function useStructureModel(projectId: string) {
  const structureQuery = useProjectStructure(projectId);
  const { data: structure, isLoading } = structureQuery;
  const tasksQuery = useProjectTaskPages(projectId);
  const { hasNextPage, isFetchingNextPage, isError: tasksError, fetchNextPage } = tasksQuery;
  // Дерево показывает все задачи проекта (AUD-014, #866): догружаем хвост
  // страниц в фоне, но не держим весь экран за скелетоном после первой страницы —
  // фоновые догрузки не блокируют клики и переключение вкладок (#2053).
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !tasksError) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, tasksError, fetchNextPage]);
  const isLoadingMoreTasks = isFetchingNextPage || (!!hasNextPage && !tasksError);
  // Реестр колонок — с атрибутами папок и задач (#632); атрибуты скрыты по
  // умолчанию, включённые приходят из пресета вида.
  const fields = useStructureFields();
  const filterDefs = useCustomFieldFilterDefs('node', nodeValuesOf);
  const {
    fields: viewFields,
    visibleFields,
    sort,
    setWidth,
    setWidths,
    toggleField,
    togglePin,
    resetWidths,
    hasManualWidths,
    cycleSort,
    commitOrder,
    widthSet,
    tablePrefs,
  } = useViewFields(STRUCTURE_VIEW_KEY, fields);
  const columnsBridge = useMemo(
    () => createViewStoreColumnsBridge(STRUCTURE_VIEW_KEY, 'folder', viewFields),
    [viewFields],
  );
  const toolbar = useFilterWorkspace({
    viewKey: 'projects.structure',
    entity: 'folder',
    defs: filterDefs,
    projectId,
    columnsBridge,
    // Дерево папок фильтруется локально по `toolbar.filters`, без сложного серверного дерева.
    advancedEnabled: false,
  });

  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [noNodeCollapsed, setNoNodeCollapsed] = useState(false);

  const rawTasks = useMemo(
    () => tasksQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [tasksQuery.data],
  );
  // Отложенное применение догружаемых пачек задач и поискового запроса не блокирует ввод и вкладки (#2053).
  const tasks = useDeferredValue(rawTasks);
  const deferredQuery = useDeferredValue(toolbar.query);
  const nodes = useMemo<ProjectNode[]>(() => structure?.nodes ?? [], [structure]);
  const kinds = useMemo<NodeKind[]>(() => structure?.kinds ?? [], [structure]);
  const kindById = useMemo(() => new Map(kinds.map((l) => [l.id, l])), [kinds]);
  const customFieldRefs = useMemo<CustomFieldRef[]>(
    () => structure?.customFieldRefs ?? [],
    [structure],
  );
  // Ссылки значений папок — карта по id (одним срезом на весь проект, О2).
  const nodeRefs = useMemo(() => attributeRefs({ customFieldRefs }), [customFieldRefs]);
  // Определения атрибутных колонок по id поля: ячейка рендерит значение по
  // грамматике типа, не зная, из какого модуля пришёл атрибут.
  const attributeDefinitions = useMemo(() => {
    const map = new Map<string, CustomFieldDefinition>();
    for (const field of viewFields) {
      if (field.attribute) map.set(field.id, field.attribute);
    }
    return map;
  }, [viewFields]);
  const rows = useMemo(() => buildStructureRows(nodes, tasks), [nodes, tasks]);
  const filtered = useMemo(() => filterStructureRows(rows, deferredQuery), [rows, deferredQuery]);
  const visible = useMemo(
    () => filterVisibleRows(filtered, deferredQuery ? EMPTY_COLLAPSED : collapsed),
    [filtered, collapsed, deferredQuery],
  );
  const noNodeIndex = visible.findIndex((row) => row.kind === 'noNode');
  const treeRows = useMemo(
    () => (noNodeIndex >= 0 ? visible.slice(0, noNodeIndex) : visible),
    [visible, noNodeIndex],
  );
  const noNodeRow = useMemo(
    () => (noNodeIndex >= 0 ? (visible[noNodeIndex] as StructureNoNodeRow) : null),
    [visible, noNodeIndex],
  );
  const noNodeTasks = useMemo(
    () => (noNodeRow && (!noNodeCollapsed || deferredQuery) ? visible.slice(noNodeIndex + 1) : []),
    [noNodeRow, noNodeCollapsed, deferredQuery, visible, noNodeIndex],
  );
  const visibleRows = useMemo<StructureRow[]>(
    () => [...treeRows, ...(noNodeRow ? [noNodeRow] : []), ...noNodeTasks],
    [treeRows, noNodeRow, noNodeTasks],
  );
  const rowKeys = useMemo(
    () =>
      visibleRows.flatMap((row) =>
        row.kind === 'noNode' ? [] : [rowKey(row as StructureNodeRow | StructureTaskRow)],
      ),
    [visibleRows],
  );
  const selection = useRowSelection(rowKeys);
  const selectedNodeIds = useMemo(
    () => [...selection.selected].filter((key) => key.startsWith('n:')).map((key) => key.slice(2)),
    [selection.selected],
  );
  const selectedTaskIds = useMemo(
    () => [...selection.selected].filter((key) => key.startsWith('t:')).map((key) => key.slice(2)),
    [selection.selected],
  );
  const branchIds = useMemo(
    () =>
      rows.flatMap((r) =>
        r.kind === 'node' && r.hasChildren
          ? [r.node.id]
          : r.kind === 'task' && r.hasChildren
            ? [r.task.id]
            : [],
      ),
    [rows],
  );
  return {
    isLoading: isLoading || tasksQuery.isLoading,
    isLoadingMoreTasks,
    isError: structureQuery.isError,
    refetchStructure: structureQuery.refetch,
    toolbar,
    collapsed,
    setCollapsed,
    noNodeCollapsed,
    setNoNodeCollapsed,
    /** Полный реестр колонок вида — шестерёнка показывает его целиком. */
    fields: viewFields,
    filterDefs,
    visibleFields,
    sort,
    setWidth,
    setWidths,
    toggleField,
    togglePin,
    resetWidths,
    hasManualWidths,
    cycleSort,
    commitOrder,
    tablePrefs,
    viewKey: STRUCTURE_VIEW_KEY,
    tasks,
    nodes,
    folderTree: structure?.folderTree ?? null,
    kinds,
    kindById,
    customFieldRefs,
    nodeRefs,
    attributeDefinitions,
    rows,
    filtered,
    treeRows,
    noNodeRow,
    noNodeTasks,
    selection,
    selectedNodeIds,
    selectedTaskIds,
    branchIds,
    widthSet,
  };
}
