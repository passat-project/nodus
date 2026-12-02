import {
  ui,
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

/** Ось `BoardAxis` поверх объединённых колонок (#438): раскладывает задачи по
 *  id объединённой колонки и подбирает целевую стадию типа при оптимистичном DnD. */
export function mergedColumnAxis(columns: readonly MergedKanbanColumn[]): BoardAxis {
  const stageToColumn = new Map<string, MergedKanbanColumn>();
  const columnById = new Map<string, MergedKanbanColumn>();
  for (const col of columns) {
    columnById.set(col.id, col);
    for (const stageId of col.stageIds) {
      stageToColumn.set(stageId, col);
    }
  }

  return {
    keyOf: (task: TaskListItem) => stageToColumn.get(task.stage.id)?.id ?? task.stage.id,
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
