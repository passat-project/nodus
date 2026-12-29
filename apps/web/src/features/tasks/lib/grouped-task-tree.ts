import type { TaskListItem } from '@nodus/contracts';

import { buildTaskRows, filterVisibleRows } from '../../../shared/tasks/task-tree.js';

/** Метаданные строки в дереве внутри группы (для отступа и кнопки раскрытия). */
export interface GroupedTaskTreeMeta {
  depth: number;
  hasChildren: boolean;
  childCount: number;
  collapsed: boolean;
}

export interface GroupedTaskTreeResult {
  /** Строки в DFS-порядке внутри каждой группы (свёрнутые ветви скрыты). */
  rows: TaskListItem[];
  /** Метаданные видимых строк по id задачи. */
  meta: Map<string, GroupedTaskTreeMeta>;
}

/**
 * Дерево подзадач внутри групп сгруппированного списка задач (#1926).
 *
 * Группировка приходит с сервера (порядок строк — сначала по полю группы,
 * затем по базовой сортировке), а визуальная вложенность строится локально
 * по каждой группе: родитель и его подзадачи связываются, только если обе
 * строки попали в одну группу (при группировке по стадии/исполнителю/сроку
 * подзадача может оказаться в другой группе и остаётся там корнем).
 * Свёрнутая ветка скрывает потомков, но серверные счётчики/итоги группы не
 * пересчитываются — заголовок группы продолжает показывать полный размер.
 */
export function buildGroupedTaskTree(
  rows: readonly TaskListItem[],
  groupKeyOf: (task: TaskListItem) => string | number | null,
  collapsed: ReadonlySet<string>,
): GroupedTaskTreeResult {
  const byGroup = new Map<string | number | null, TaskListItem[]>();
  for (const row of rows) {
    const key = groupKeyOf(row);
    const bucket = byGroup.get(key);
    if (bucket) bucket.push(row);
    else byGroup.set(key, [row]);
  }

  const ordered: TaskListItem[] = [];
  const meta = new Map<string, GroupedTaskTreeMeta>();
  for (const groupRows of byGroup.values()) {
    const visible = filterVisibleRows(buildTaskRows(groupRows), collapsed);
    for (const row of visible) {
      ordered.push(row.task);
      meta.set(row.task.id, {
        depth: row.depth,
        hasChildren: row.hasChildren,
        childCount: row.childCount,
        collapsed: row.hasChildren && collapsed.has(row.task.id),
      });
    }
  }
  return { rows: ordered, meta };
}
