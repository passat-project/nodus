import {
  ui,
  type StageColor,
  type TaskListItem,
  type TaskStage,
  type TaskStageWithCount,
  type TaskSystemState,
} from '@nodus/contracts';

import type { BoardAxis } from './kanban-board.js';

/** Канонический порядок этапов работы на канбане (#438, ADR-0026). */
export const KANBAN_STAGE_STATES: readonly TaskSystemState[] = [
  'backlog',
  'active',
  'paused',
  'done',
  'closed',
];

/** Префикс id системной колонки в режиме «Все типы» (#438). */
const SYSTEM_COLUMN_PREFIX = 'system:';

/** Цвета системных колонок канбана в режиме «Все типы» (токены темы). */
const SYSTEM_COLUMN_COLORS: Record<TaskSystemState, StageColor> = {
  backlog: 'neutral',
  active: 'info',
  paused: 'warning',
  done: 'violet',
  closed: 'success',
};

/** Объединённая колонка канбана по реальным статусам маршрутов (#438):
 *  статусы с одинаковым именем внутри одного этапа складываются в одну колонку. */
export interface MergedKanbanColumn extends TaskStageWithCount {
  /** Все id стадий разных типов, объединённых в эту колонку. */
  stageIds: string[];
  /** Индекс стадий этой колонки по id типа задачи (для точного DnD). */
  stagesByType: Readonly<Record<string, TaskStageWithCount[]>>;
}

/** Группа колонок одного этапа с общей тонкой подписью над ней. */
export interface KanbanStageGroup {
  state: TaskSystemState;
  label: string;
  columns: MergedKanbanColumn[];
}

/** Нормализация имени статуса для слияния одинаковых названий внутри этапа. */
function normalizedStageName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Склеивает статусы маршрутов в колонки канбана (#438):
 * - одинаковые названия статусов внутри одного этапа (`systemState`) → одна колонка;
 * - сортировка: этап (`KANBAN_STAGE_STATES`) → минимальный `order` → имя;
 * - при `hideEmpty = true` (сквозные режимы без фильтра по одному типу) пустые
 *   колонки скрываются; при выборе конкретного типа показывается весь его маршрут.
 */
export function mergeKanbanColumns(
  stages: readonly TaskStageWithCount[],
  options: { hideEmpty: boolean } = { hideEmpty: true },
): MergedKanbanColumn[] {
  const buckets = new Map<string, TaskStageWithCount[]>();
  for (const stage of stages) {
    const key = `${stage.systemState}::${normalizedStageName(stage.name)}`;
    const list = buckets.get(key);
    if (list) list.push(stage);
    else buckets.set(key, [stage]);
  }

  const columns: MergedKanbanColumn[] = [];
  for (const [key, list] of buckets) {
    const sorted = [...list].sort(
      (a, b) =>
        a.order - b.order ||
        normalizedStageName(a.name).localeCompare(normalizedStageName(b.name), 'ru'),
    );
    const count = sorted.reduce((sum, s) => sum + s.count, 0);
    const overdueCount = sorted.reduce((sum, s) => sum + s.overdueCount, 0);
    if (options.hideEmpty && count === 0) continue;

    const first = sorted[0]!;
    const stagesByType: Record<string, TaskStageWithCount[]> = {};
    for (const stage of sorted) {
      const typeKey = stage.typeId ?? '_single';
      const byType = stagesByType[typeKey];
      if (byType) byType.push(stage);
      else stagesByType[typeKey] = [stage];
    }

    columns.push({
      id: sorted.length === 1 ? first.id : key,
      name: first.name,
      order: Math.min(...sorted.map((s) => s.order)),
      systemState: first.systemState,
      color: first.color,
      outcome: first.outcome ?? null,
      count,
      overdueCount,
      stageIds: sorted.map((s) => s.id),
      stagesByType,
    });
  }

  const stateRank = (state: TaskSystemState) => {
    const idx = KANBAN_STAGE_STATES.indexOf(state);
    return idx === -1 ? 99 : idx;
  };
  return columns.sort(
    (a, b) =>
      stateRank(a.systemState) - stateRank(b.systemState) ||
      a.order - b.order ||
      a.name.localeCompare(b.name, 'ru'),
  );
}

/** Группирует объединённые колонки по этапам для верхних подписей над группами. */
export function groupColumnsByState(columns: readonly MergedKanbanColumn[]): KanbanStageGroup[] {
  const byState = new Map<TaskSystemState, MergedKanbanColumn[]>();
  for (const col of columns) {
    const list = byState.get(col.systemState);
    if (list) list.push(col);
    else byState.set(col.systemState, [col]);
  }
  const groups: KanbanStageGroup[] = [];
  for (const state of KANBAN_STAGE_STATES) {
    const cols = byState.get(state);
    if (cols && cols.length > 0) {
      groups.push({
        state,
        label: ui.automation.bands[state],
        columns: cols,
      });
    }
  }
  return groups;
}

/**
 * Строит системные колонки канбана для режима «Все типы» (#438):
 * Ожидание (`backlog`) | В работе (`active`) | Пауза (`paused`, скрыта если пуста) |
 * На утверждении (`done`) | Итог (`closed`, скрыт в «Моих действиях» если пуст).
 * Каждая колонка собирает `stageIds` всех стадий этого системного этапа.
 */
export function buildSystemStateColumns(
  stages: readonly TaskStageWithCount[],
  options: { hideEmptyPaused?: boolean; hideEmptyClosed?: boolean } = {},
): MergedKanbanColumn[] {
  const hideEmptyPaused = options.hideEmptyPaused ?? true;
  const hideEmptyClosed = options.hideEmptyClosed ?? false;
  const columns: MergedKanbanColumn[] = [];

  KANBAN_STAGE_STATES.forEach((state, index) => {
    const matched = stages.filter((s) => s.systemState === state);
    const count = matched.reduce((sum, s) => sum + s.count, 0);
    const overdueCount = matched.reduce((sum, s) => sum + s.overdueCount, 0);
    if (state === 'paused' && hideEmptyPaused && count === 0) return;
    if (state === 'closed' && hideEmptyClosed && count === 0) return;

    const stagesByType: Record<string, TaskStageWithCount[]> = {};
    for (const stage of matched) {
      const typeKey = stage.typeId ?? '_single';
      const byType = stagesByType[typeKey];
      if (byType) byType.push(stage);
      else stagesByType[typeKey] = [stage];
    }

    columns.push({
      id: `${SYSTEM_COLUMN_PREFIX}${state}`,
      name: ui.tasks.systemColumns[state],
      order: index,
      systemState: state,
      color: SYSTEM_COLUMN_COLORS[state],
      outcome: null,
      count,
      overdueCount,
      stageIds: matched.map((s) => s.id),
      stagesByType,
    });
  });

  return columns;
}

/** Ось `BoardAxis` поверх объединённых колонок (#438): раскладывает задачи по
 *  id объединённой/системной колонки и подбирает целевую стадию типа при DnD. */
export function mergedColumnAxis(columns: readonly MergedKanbanColumn[]): BoardAxis {
  const stageToColumn = new Map<string, MergedKanbanColumn>();
  const columnById = new Map<string, MergedKanbanColumn>();
  const systemColumns = new Map<TaskSystemState, MergedKanbanColumn>();
  for (const col of columns) {
    columnById.set(col.id, col);
    if (col.id.startsWith(SYSTEM_COLUMN_PREFIX)) {
      systemColumns.set(col.systemState, col);
    }
    for (const stageId of col.stageIds) {
      stageToColumn.set(stageId, col);
    }
  }

  return {
    keyOf: (task: TaskListItem) =>
      stageToColumn.get(task.stage.id)?.id ??
      systemColumns.get(task.stage.systemState)?.id ??
      task.stage.id,
    withStage: (task: TaskListItem, targetStage: TaskStage): TaskListItem => {
      const col = columnById.get(targetStage.id);
      const matched =
        col?.stagesByType[task.type.id]?.[0] ?? col?.stagesByType._single?.[0] ?? targetStage;
      const nextStageId =
        col?.stagesByType[task.type.id]?.[0]?.id ?? col?.stageIds[0] ?? matched.id;
      return {
        ...task,
        stage: {
          id: nextStageId,
          name: matched.name,
          order: matched.order,
          systemState: matched.systemState,
          color: matched.color,
          outcome: matched.outcome ?? null,
        },
      };
    },
  };
}

/** Целевые стадии данного типа задачи внутри выбранной объединённой колонки. */
export function targetStagesForTask(
  column: MergedKanbanColumn,
  typeId: string,
): TaskStageWithCount[] {
  return column.stagesByType[typeId] ?? column.stagesByType._single ?? [];
}
