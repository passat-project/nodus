import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { TaskListItem, WorkflowTransition } from '@nodus/contracts';

import { api } from '../../../shared/api-client.js';
import { tasksKeys } from '../../../shared/api/tasks-keys.js';
import type { MergedKanbanColumn } from '../../../shared/lib/board/merged-columns.js';

/**
 * Вычисляет множество ID колонок канбана, куда разрешено отпустить перетаскиваемую
 * карточку: колонка её исходного статуса (для перестановки порядка) плюс колонки
 * всех доступных переходов маршрута.
 */
export function computeAllowedDropColumns(
  originStageId: string,
  transitions: readonly WorkflowTransition[],
  columns: readonly Pick<MergedKanbanColumn, 'id' | 'stageIds'>[],
): ReadonlySet<string> {
  const targetStageIds = new Set(transitions.map((t) => t.toStageId));
  targetStageIds.add(originStageId);
  const allowed = new Set<string>();
  for (const col of columns) {
    if (col.stageIds.some((id) => targetStageIds.has(id))) {
      allowed.add(col.id);
    }
  }
  return allowed;
}

/**
 * Подгружает доступные переходы для перетаскиваемой карточки канбана и возвращает
 * множество разрешённых колонок сброса (`null`, пока перетаскивание не активно
 * или список переходов ещё грузится).
 */
export function useKanbanDropTargets(
  activeTask: TaskListItem | null | undefined,
  columns: readonly MergedKanbanColumn[],
): ReadonlySet<string> | null {
  const activeTaskId = activeTask?.id ?? null;
  const dragTransitions = useQuery({
    queryKey: tasksKeys.transitions(activeTaskId ?? ''),
    queryFn: () => api<WorkflowTransition[]>(`/tasks/${activeTaskId!}/transitions`),
    enabled: Boolean(activeTaskId),
    staleTime: 10_000,
  });

  return useMemo<ReadonlySet<string> | null>(() => {
    if (!activeTask || !dragTransitions.data) return null;
    return computeAllowedDropColumns(activeTask.stage.id, dragTransitions.data, columns);
  }, [activeTask, dragTransitions.data, columns]);
}
