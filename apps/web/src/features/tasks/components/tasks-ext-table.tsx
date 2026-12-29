import { useCallback, useMemo, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import {
  ui,
  type ListSort,
  type TaskListItem,
  type TaskListMode,
  type ViewSort,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { projectsAvailable } from '../../../shared/api/projects-available.js';
import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import { useCustomFieldDefinitions } from '../../../shared/custom-fields/queries.js';
import { taskRowValue } from '../../../shared/views/list-ext/list-field-values.js';
import {
  sortableListFieldOfColumn,
  type ListExtParams,
} from '../../../shared/views/list-ext/list-ext-query.js';
import { useGroupKeyLabeler } from '../../../shared/views/list-ext/use-list-lookups.js';
import type { ListExtState } from '../../../shared/views/list-ext/use-list-ext.js';
import { DataTable } from '../../../shared/views/data-table.js';
import type { ActiveListFilter } from '../../../shared/views/list-filters.js';
import { useFilteredList } from '../../../shared/views/use-list-toolbar.js';
import { useTaskTableFields } from '../../../shared/views/task-table-fields.js';
import { useTasksPages } from '../api/tasks-api.js';
import { buildGroupedTaskTree } from '../lib/grouped-task-tree.js';
import { GroupedTaskTitle } from './grouped-task-title.js';

/** Пустое множество свёрнутых веток (стабильная ссылка для useMemo). */
const EMPTY_COLLAPSED: ReadonlySet<string> = new Set();

/**
 * Плоский журнал задач с расширением (#435): когда в панели выбрана
 * группировка, журнал-дерево сменяется таблицей той же машины
 * shared/views — заголовки групп со счётчиком и итогами (свернуть/развернуть),
 * строка итогов, серверная сортировка по любой колонке. Внутри каждой группы
 * сохраняется визуальная вложенность подзадач с раскрытием ветки (#1926);
 * серверные счётчики/итоги группы не пересчитываются. Реестр колонок —
 * единый плоский список задач (task-table-fields), память вида «tasks.list»
 * общая с деревом (id колонок совпадают).
 */
export function TasksExtTable({
  viewKey = 'tasks.list',
  scope,
  mode,
  role,
  typeId,
  search,
  extParams,
  ext,
  filter,
  lookupDefs,
  hasActiveFilters = false,
  onResetFilters,
}: {
  /** Ключ поверхности хранения колонок/ширин (`tasks.list` или `tasks.list.type.<uuid>`, #1925). */
  viewKey?: string;
  scope?: 'mine' | 'all';
  mode?: TaskListMode;
  role?: 'assignee' | 'creator' | 'coexecutor' | 'observer';
  typeId?: string;
  search?: string;
  extParams: ListExtParams;
  ext: ListExtState;
  /** Остаток клиентской фильтрации (атрибуты уже применил сервер). */
  filter?: ActiveListFilter<TaskListItem>;
  /** Полные определения фильтров для подписей групп атрибутных полей (`cf.*`)
   *  (в `filter.defs` лежат только клиентские ключи без серверных полей). */
  lookupDefs?: readonly { id: string; options?: { value: string; label: string }[] }[];
  /** Сужена ли выборка поиском/фильтром/ролью/типом (#1970). */
  hasActiveFilters?: boolean;
  /** Сброс поиска, фильтров, роли и типа (#1970). */
  onResetFilters?: () => void;
}) {
  const deciderOnly = filter?.state.role === 'decider';
  const effectiveRole = deciderOnly ? 'decider' : mode === 'all_mine' ? role : undefined;
  const { data, isLoading, isError, refetch, hasNextPage, isFetchingNextPage, fetchNextPage } =
    useTasksPages(mode ?? scope ?? 'mine', effectiveRole, search, extParams, typeId);
  const openCard = useOpenCard();
  const fields = useTaskTableFields({ projectVisible: projectsAvailable(), typeId });
  const { data: definitions } = useCustomFieldDefinitions('task');
  const items = useMemo(() => data?.pages.flatMap((page) => page.items) ?? [], [data]);
  const groupRowNames = useMemo(() => buildTaskGroupNames(items), [items]);
  const labeler = useGroupKeyLabeler('task', definitions, {
    rowNames: groupRowNames,
    optionsByField: optionsByDefs(lookupDefs ?? filter?.defs),
  });
  const rows = useFilteredList(items, filter);

  // #1926: при группировке внутри каждой группы строим дерево подзадач.
  // Состояние свёрнутых веток привязано к выбранному полю группировки —
  // смена поля начинает новую группировку с развёрнутыми ветками.
  const groupField = extParams.group?.field;
  const [collapsedState, setCollapsedState] = useState<{
    field: string | undefined;
    ids: ReadonlySet<string>;
  }>(() => ({ field: undefined, ids: EMPTY_COLLAPSED }));
  const collapsed = collapsedState.field === groupField ? collapsedState.ids : EMPTY_COLLAPSED;
  const toggleBranch = useCallback(
    (taskId: string) => {
      setCollapsedState((prev) => {
        const base = prev.field === groupField ? prev.ids : EMPTY_COLLAPSED;
        const next = new Set(base);
        if (next.has(taskId)) next.delete(taskId);
        else next.add(taskId);
        return { field: groupField, ids: next };
      });
    },
    [groupField],
  );
  const groupKeyOf = useCallback(
    (task: TaskListItem) => (groupField ? taskRowValue(task, groupField, definitions) : null),
    [definitions, groupField],
  );
  const grouped = useMemo(
    () => (extParams.group ? buildGroupedTaskTree(rows, groupKeyOf, collapsed) : null),
    [collapsed, extParams.group, groupKeyOf, rows],
  );
  const displayRows = grouped?.rows ?? rows;
  const displayFields = useMemo(() => {
    if (!grouped) return fields;
    return fields.map((field) =>
      field.id === 'title'
        ? {
            ...field,
            render: (task: TaskListItem) => (
              <GroupedTaskTitle
                task={task}
                meta={grouped.meta.get(task.id)}
                onToggleBranch={toggleBranch}
              >
                {field.render(task)}
              </GroupedTaskTitle>
            ),
          }
        : field,
    );
  }, [fields, grouped, toggleBranch]);

  const serverSort = useMemo<ViewSort | null>(() => {
    const first = extParams.sort[0] as ListSort | undefined;
    return first ? { field: columnIdOfServer(first.field), dir: first.dir } : null;
  }, [extParams.sort]);

  const handleOpenTaskRow = useCallback(
    (task: TaskListItem, rowEl: HTMLElement) =>
      openCard({ kind: 'task', id: task.id }, rowEl.getBoundingClientRect()),
    [openCard],
  );
  const taskRowKey = useCallback((task: TaskListItem) => task.id, []);

  return (
    <DataTable
      viewKey={viewKey}
      label={ui.nav.tasks}
      selectable={false}
      defs={displayFields}
      rows={displayRows}
      rowKey={taskRowKey}
      isLoading={isLoading}
      isError={isError}
      onRetry={() => void refetch()}
      emptyTitle={hasActiveFilters ? ui.filters.notFound : ui.common.empty}
      emptyDescription={hasActiveFilters ? ui.tasks.filteredEmptyText : undefined}
      emptyAction={
        hasActiveFilters && onResetFilters ? (
          <Button onClick={onResetFilters}>
            <RotateCcw data-icon="inline-start" />
            {ui.tasks.resetFilters}
          </Button>
        ) : undefined
      }
      hasNextPage={hasNextPage}
      isFetchingNextPage={isFetchingNextPage}
      onLoadMore={() => void fetchNextPage()}
      onOpenRow={handleOpenTaskRow}
      ext={{
        serverSort,
        onServerSortCycle: (fieldId) =>
          ext.cycleColumnSort(fieldId, (id) => sortableListFieldOfColumn(id, 'task')),
        isServerSortable: (field: { id: string }) =>
          sortableListFieldOfColumn(field.id, 'task') !== null,
        groups: extParams.group
          ? {
              buckets: data?.pages[0]?.groups ?? [],
              keyOf: groupKeyOf,
              labelOf: (key) => labeler(extParams.group!.field, key),
            }
          : undefined,
        totals:
          extParams.totals.length > 0
            ? { values: data?.pages[0]?.totals ?? [], defs: extParams.totals }
            : undefined,
      }}
    />
  );
}

/** Колонка реестра для поля сервера: id совпадают (кроме редко расходящихся —
 *  стрелка не показывается, сортировка всё равно действует). */
function columnIdOfServer(field: string): string {
  return field;
}

/** Собирает запасной словарь `id → имя` из загруженных строк задач для заголовков
 *  групп (закрывает проекты вне общего справочника, например архивные или закрытые
 *  для внешнего участника, и остальные ссылки пока справочники грузятся). */
export function buildTaskGroupNames(rows: readonly TaskListItem[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const row of rows) {
    names.set(row.stage.id, row.stage.name);
    names.set(row.type.id, row.type.name);
    if (row.project) names.set(row.project.id, row.project.name);
    if (row.assignee) names.set(row.assignee.id, row.assignee.displayName);
    if (row.creator) names.set(row.creator.id, row.creator.displayName);
    if (row.decidedBy) names.set(row.decidedBy.id, row.decidedBy.displayName);
  }
  return names;
}

/** Варианты атрибутных полей из дефов панели (подписи ключей групп enum). */
function optionsByDefs(
  defs: readonly { id: string; options?: { value: string; label: string }[] }[] | undefined,
): Map<string, { value: string; label: string }[]> {
  const map = new Map<string, { value: string; label: string }[]>();
  for (const def of defs ?? []) {
    if (def.options?.length) map.set(def.id, def.options);
  }
  return map;
}
