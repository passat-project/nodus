import { useCallback, useMemo } from 'react';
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
  listFieldOfColumn,
  type ListExtParams,
} from '../../../shared/views/list-ext/list-ext-query.js';
import { useGroupKeyLabeler } from '../../../shared/views/list-ext/use-list-lookups.js';
import type { ListExtState } from '../../../shared/views/list-ext/use-list-ext.js';
import { DataTable } from '../../../shared/views/data-table.js';
import type { ActiveListFilter } from '../../../shared/views/list-filters.js';
import { useFilteredList } from '../../../shared/views/use-list-toolbar.js';
import { useTaskTableFields } from '../../../shared/views/task-table-fields.js';
import { useTasksPages } from '../api/tasks-api.js';

/**
 * Плоский журнал задач с расширением (#435): когда в панели выбрана
 * группировка, журнал-дерево сменяется плоской таблицей той же машины
 * shared/views — заголовки групп со счётчиком и итогами (свернуть/развернуть),
 * строка итогов, серверная сортировка по любой колонке. Реестр колонок —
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
      selectable={false}
      defs={fields}
      rows={rows}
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
          ext.cycleColumnSort(fieldId, (id) => listFieldOfColumn(id, 'task')),
        isServerSortable: (field: { id: string }) => listFieldOfColumn(field.id, 'task') !== null,
        groups: extParams.group
          ? {
              buckets: data?.pages[0]?.groups ?? [],
              keyOf: (task) => taskRowValue(task, extParams.group!.field, definitions),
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
