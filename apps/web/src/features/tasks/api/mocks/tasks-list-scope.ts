import type { TaskListItem, TaskStage, WorkflowDetail } from '@nodus/contracts';
import { ErrorCode, isOpenState } from '@nodus/contracts';
import { HttpResponse } from 'msw';

import { demoStages } from '../../../../shared/mocks/data/task-stages.js';
import {
  demoSubtasks,
  detailsExtra,
  globalStageForPersonal,
} from '../../../../shared/mocks/data/tasks.js';
import { demoProcessTypes, demoWorkflowDetails } from '../../../../shared/mocks/data/workflows.js';

/** Возвращает стандартный 404-ответ мока. */
export function taskMockNotFound(message: string) {
  return HttpResponse.json({ code: ErrorCode.NOT_FOUND, message }, { status: 404 });
}

/** Идентификаторы архивных маршрутов, не попадающих в живой каталог стадий. */
export const archivedWorkflowIds = new Set(
  demoProcessTypes.filter((t) => t.archivedAt).map((t) => t.workflowId),
);

/** Возвращает `workflowId` живого типа процесса (архивный тип стадии не отдаёт). */
export function workflowIdOfType(typeId: string): string | null {
  return demoProcessTypes.find((t) => t.id === typeId && !t.archivedAt)?.workflowId ?? null;
}

/** Возвращает человекочитаемое имя типа процесса по идентификатору. */
export function typeNameOf(typeId: string): string | undefined {
  return demoProcessTypes.find((t) => t.id === typeId)?.name;
}

/** Возвращает список описаний маршрутов для каталога стадий с учётом фильтра по типу. */
export function workflowDetailsForStages(typeId: string | null): WorkflowDetail[] {
  const sources = typeId
    ? [demoWorkflowDetails[workflowIdOfType(typeId) ?? '']]
    : Object.values(demoWorkflowDetails).filter((d) => !archivedWorkflowIds.has(d.id));
  return sources.filter(Boolean) as WorkflowDetail[];
}

/**
 * Мок-приближение к `TasksService.create`: подбирает начальную стадию
 * по явному `stageId` или по системному состоянию колонки «Моего плана».
 */
export function initialStageFor(stageId: string | undefined, column: TaskStage | undefined) {
  const starts = demoStages.filter((s) => isOpenState(s.systemState));
  const initial = starts[0];
  if (stageId) return starts.find((s) => s.id === stageId);
  if (column && isOpenState(column.systemState)) {
    return globalStageForPersonal(column, starts);
  }
  return initial;
}

/** Ищет подзадачу по идентификатору в моковом хранилище `demoSubtasks`. */
export function findSubtask(id: string): TaskListItem | undefined {
  return Object.values(demoSubtasks)
    .flat()
    .find((t) => t.id === id);
}

/**
 * Фильтр демо-задач по режиму, роли и проекту (#438): используется и в
 * `GET /api/v1/tasks`, и в `GET /api/v1/tasks/stages`, чтобы списки задач и
 * счётчики колонок не расходились в моках.
 */
export function filterDemoTasksByScope(
  tasks: readonly TaskListItem[],
  params: {
    mode: string | null;
    role: string | null;
    projectId: string | null;
    actorId: string;
  },
): TaskListItem[] {
  // Пресет «Ждут моего решения» (#433): в демо-мире источников решающих
  // нет — честный пустой список, чтобы не показывать чужие задачи.
  if (params.role === 'decider') return [];
  let filtered = [...tasks];
  if (params.mode === 'my_actions') {
    filtered = filtered.filter(
      (t) => t.stage.systemState !== 'closed' && t.assignee?.id === params.actorId,
    );
  } else if (params.mode === 'my_unread') {
    filtered = filtered.filter(
      (t) => t.stage.systemState !== 'closed' && (t.unreadCommentsCount ?? 0) > 0,
    );
  } else if (params.mode === 'my_overdue') {
    const now = Date.now();
    filtered = filtered.filter(
      (t) =>
        (t.stage.systemState === 'backlog' ||
          t.stage.systemState === 'active' ||
          t.stage.systemState === 'paused') &&
        t.deadline !== null &&
        Date.parse(t.deadline) < now &&
        (t.assignee?.id === params.actorId ||
          t.creator.id === params.actorId ||
          t.participants.some((p) => p.id === params.actorId)),
    );
  } else if (params.mode === 'all_mine' && !params.role) {
    filtered = filtered.filter(
      (t) =>
        t.assignee?.id === params.actorId ||
        t.creator.id === params.actorId ||
        t.participants.some((p) => p.id === params.actorId) ||
        Boolean(detailsExtra[t.id]?.observers.some((o) => o.id === params.actorId)),
    );
  }
  if (params.projectId) {
    filtered = filtered.filter((t) => t.project?.id === params.projectId);
  }
  if (params.role === 'assignee') {
    filtered = filtered.filter((t) => t.assignee?.id === params.actorId);
  } else if (params.role === 'creator') {
    filtered = filtered.filter((t) => t.creator.id === params.actorId);
  } else if (params.role === 'coexecutor') {
    filtered = filtered.filter((t) => t.participants.some((p) => p.id === params.actorId));
  } else if (params.role === 'observer') {
    filtered = filtered.filter((t) =>
      detailsExtra[t.id]?.observers.some((o) => o.id === params.actorId),
    );
  }
  return filtered;
}
