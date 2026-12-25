import type { QueryClient } from '@tanstack/react-query';
import { TASK_EVENTS, type Paginated, type TaskListItem } from '@nodus/contracts';

import { isMyOverdueKanbanKey } from '../api/task-invalidate.js';
import { tasksKeys } from '../api/tasks-keys.js';
import { stageIdOfColumnKey } from '../lib/board/kanban-column-key.js';
import type { KeyBatcher } from './invalidation-batcher.js';

/** Поля `task.updated`, способные включить задачу в проектный или отфильтрованный канбан. */
const FILTERABLE_UPDATE_FIELDS = new Set([
  'projectId',
  'priority',
  'deadline',
  'title',
  'description',
  'nodeId',
  'plannedMinutes',
  'customFields',
]);

/** Проверяет, относится ли поле `task.updated` к фильтруемым (включая кастомные `cf.*`). */
function isFilterableUpdateField(field: unknown): boolean {
  return (
    typeof field === 'string' && (FILTERABLE_UPDATE_FIELDS.has(field) || field.startsWith('cf.'))
  );
}

/** Признак проектного канбана (`['tasks', 'kanban', 'project:<id>...', ...]`). */
function isProjectKanbanKey(queryKey: readonly unknown[]): boolean {
  return typeof queryKey[2] === 'string' && queryKey[2].startsWith('project:');
}

/** Признак канбана с активным серверным фильтром (`|flt:`) или поиском (`{ search }`). */
function isFilteredKanbanKey(queryKey: readonly unknown[]): boolean {
  if (typeof queryKey[2] === 'string' && queryKey[2].includes('|flt:')) return true;
  return typeof queryKey[3] === 'object' && queryKey[3] !== null && 'search' in queryKey[3];
}

const stringsOf = (...values: unknown[]): string[] =>
  values.filter((v): v is string => typeof v === 'string');

interface ColumnInCache {
  key: readonly unknown[];
  stageId: string;
  page: Paginated<TaskListItem> | undefined;
}

/** Колонки досок в кэше, сгруппированные по доске (ключ доски = ключ колонки
 *  без хвоста `'column', stageId`). */
function boardsInCache(queryClient: QueryClient): Map<string, ColumnInCache[]> {
  const boards = new Map<string, ColumnInCache[]>();
  for (const query of queryClient.getQueryCache().findAll({ queryKey: tasksKeys.kanbanAll() })) {
    const stageId = stageIdOfColumnKey(query.queryKey);
    if (!stageId) continue;
    const board = JSON.stringify(query.queryKey.slice(0, -2));
    const columns = boards.get(board) ?? [];
    columns.push({
      key: query.queryKey,
      stageId,
      page: query.state.data as Paginated<TaskListItem> | undefined,
    });
    boards.set(board, columns);
  }
  return boards;
}

/**
 * Колонки досок под событие задачи (#322), по каждой доске отдельно: та, где
 * карточка лежит (по кэшу первых страниц), и те, куда она пришла
 * (`toStageId`/`fromStageId` глобальной оси, `stageId` личной). При `task.updated`
 * и `!onBoard` дополнительно учитываются перенос в проект (`projectId`) и
 * изменение фильтруемых полей для досок с активным фильтром или поиском.
 */
export function pushKanbanKeys(
  batcher: KeyBatcher,
  queryClient: QueryClient,
  type: string,
  taskId: string | null,
  payload: Record<string, unknown>,
  newOnBoardEvents: ReadonlySet<string>,
): void {
  if (newOnBoardEvents.has(type)) {
    batcher.push(tasksKeys.kanbanAll(), 'list');
    return;
  }
  const targets = new Set(stringsOf(payload.fromStageId, payload.toStageId, payload.stageId));
  // Системные (`system:<state>`) и объединённые (`<state>::<name>`) колонки
  // режима «Все типы» (#1441): иначе целевая колонка не матчится по UUID `toStageId`.
  const states = new Set(stringsOf(payload.fromState, payload.toState));
  for (const state of states) targets.add(`system:${state}`);
  const matchesColumn = (stageId: string) => {
    if (targets.has(stageId)) return true;
    const sep = stageId.indexOf('::');
    return sep > 0 && states.has(stageId.slice(0, sep));
  };
  const trackedIds = new Set(stringsOf(taskId, payload.parentId, payload.previousParentId));
  const fields = Array.isArray(payload.fields) ? payload.fields : [];
  const affectsMyOverdue =
    type === TASK_EVENTS.OVERDUE || (type === TASK_EVENTS.UPDATED && fields.includes('deadline'));
  const projectUpdated = type === TASK_EVENTS.UPDATED && fields.includes('projectId');
  const filterableUpdated = type === TASK_EVENTS.UPDATED && fields.some(isFilterableUpdateField);
  for (const columns of boardsInCache(queryClient).values()) {
    // Матчим как саму задачу, так и подзадачи, у которых `parentId` затронут событием (#1901):
    // переименование или смена стадии offscreen-родителя обновляет тултип подзадачи без F5.
    const holds = (c: ColumnInCache) =>
      trackedIds.size > 0 &&
      (c.page?.items.some(
        (t) => trackedIds.has(t.id) || (t.parentId !== null && trackedIds.has(t.parentId)),
      ) ??
        false);
    const onBoard = columns.some(holds);
    for (const column of columns) {
      const mayHide = !onBoard && taskId !== null && Boolean(column.page?.nextCursor);
      const overdueRefresh = affectsMyOverdue && isMyOverdueKanbanKey(column.key);
      // При переносе задачи в проект или изменении фильтруемых полей задача может
      // впервые попасть на открытую проектную или отфильтрованную доску (`!onBoard`).
      const mayEnterBoard =
        !onBoard &&
        ((projectUpdated && isProjectKanbanKey(column.key)) ||
          (filterableUpdated && isFilteredKanbanKey(column.key)));
      if (
        holds(column) ||
        matchesColumn(column.stageId) ||
        mayHide ||
        overdueRefresh ||
        mayEnterBoard
      ) {
        batcher.push(column.key, 'list');
      }
    }
  }
}
