import { useEffect, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  errorMessages,
  ui,
  type ErrorCode,
  type Paginated,
  type TaskBranch,
  type TaskDetail,
  type TaskListItem,
  type TaskRelation,
  type TaskRelationKind,
} from '@nodus/contracts';
import { toast } from 'sonner';

import { api, ApiError } from '../../../shared/api-client.js';
import { projectsKeys } from '../../../shared/api/projects-list.js';
import {
  invalidateAfterTaskMutation,
  invalidateAllTasksNow,
  invalidateKanbanColumnsHolding,
  invalidateNow,
  stampRecentInvalidation,
} from '../../../shared/api/task-invalidate.js';
import { tasksKeys } from '../../../shared/api/tasks-keys.js';
import { fieldLockedText } from '../../../shared/forms/field-lock-ui.js';
import { secretProjectMembersText } from '../../../shared/tasks/secret-project-members.js';
import { moveNodeInBranch } from './task-hierarchy-tree.js';

export {
  canReparentTaskDetail,
  collectTaskTreeIds,
  moveNodeInBranch,
  relationKindLabel,
} from './task-hierarchy-tree.js';

/** Формирует человекочитаемое сообщение ошибки при смене родителя или привязке подзадачи. */
function reparentErrorMessage(error: unknown): string {
  const domain = error instanceof ApiError ? errorMessages[error.code as ErrorCode] : undefined;
  return secretProjectMembersText(error) ?? fieldLockedText(error) ?? domain ?? ui.common.saveError;
}

/**
 * Поиск доступных задач для большого окна выбора (`TaskPickerDialog`, #1965):
 * запрашивает `GET /tasks?scope=all` (с дебаунсом 180 мс и отменой устаревших запросов
 * через `AbortSignal` от TanStack Query).
 */
export function useTaskPickerSearch({
  query,
  projectId,
  enabled,
}: {
  query: string;
  projectId?: string;
  enabled: boolean;
}) {
  const trimmed = query.trim();
  const [debounced, setDebounced] = useState(trimmed);

  useEffect(() => {
    if (trimmed.length === 0) {
      setDebounced('');
      return;
    }
    const timer = window.setTimeout(() => setDebounced(trimmed), 180);
    return () => window.clearTimeout(timer);
  }, [trimmed]);

  return useQuery({
    queryKey: [...tasksKeys.search(debounced), 'picker', projectId ?? 'all'] as const,
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({
        scope: 'all',
        view: 'list',
        limit: '40',
      });
      if (debounced) params.set('search', debounced);
      if (projectId) params.set('projectId', projectId);
      return api<Paginated<TaskListItem>>(`/tasks?${params.toString()}`, { signal });
    },
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
  });
}

/**
 * Смена родителя или открепление задачи (`PATCH /tasks/:id { parentId }`, #1965):
 * оптимистично обновляет дерево `branchAll()` и карточку `detail` с полным откатом при ошибке (I4),
 * а в `onSettled` делает ровно один раунд дедуплицированных инвалидаций (включая кэш пикера).
 */
export function useReparentTask(options?: {
  onSuccess?: (result: { taskId: string; nextParentId: string | null }) => void;
}) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      taskId,
      parentId,
    }: {
      taskId: string;
      parentId: string | null;
      previousParentId?: string | null;
    }) => api<TaskListItem>(`/tasks/${taskId}`, { method: 'PATCH', body: { parentId } }),
    onMutate: async (vars) => {
      await Promise.all([
        queryClient.cancelQueries({ queryKey: tasksKeys.branchAll() }),
        queryClient.cancelQueries({ queryKey: tasksKeys.detail(vars.taskId) }),
      ]);
      const prevBranches = queryClient.getQueriesData<TaskBranch>({
        queryKey: tasksKeys.branchAll(),
      });
      for (const [key, branch] of prevBranches) {
        if (!branch) continue;
        const nextBranch = moveNodeInBranch(branch, vars.taskId, vars.parentId);
        if (nextBranch !== branch) queryClient.setQueryData(key, nextBranch);
      }
      const prevDetail = queryClient.getQueryData<TaskDetail>(tasksKeys.detail(vars.taskId));
      if (prevDetail && vars.parentId === null) {
        queryClient.setQueryData<TaskDetail>(tasksKeys.detail(vars.taskId), {
          ...prevDetail,
          parentId: null,
          parentNumber: null,
          parentTitle: null,
        });
      }
      return { prevBranches, prevDetail };
    },
    onError: (error, vars, context) => {
      if (context?.prevBranches) {
        for (const [key, branch] of context.prevBranches) {
          queryClient.setQueryData(key, branch);
        }
      }
      if (context?.prevDetail) {
        queryClient.setQueryData(tasksKeys.detail(vars.taskId), context.prevDetail);
      }
      toast.error(reparentErrorMessage(error));
    },
    onSuccess: (_server, vars) => {
      toast.success(
        vars.parentId ? ui.tasks.hierarchy.parentUpdated : ui.tasks.hierarchy.parentDetached,
      );
      options?.onSuccess?.({ taskId: vars.taskId, nextParentId: vars.parentId });
    },
    onSettled: (_data, error, vars) => {
      if (error) return;
      invalidateAfterTaskMutation(queryClient, vars.taskId, { structure: true });
      // Дедуплицированная инвалидация гейтов старого и нового родителя без повторных `branchAll()`/`structures()`.
      const affectedParents = [
        ...new Set(
          [vars.previousParentId, vars.parentId].filter((id): id is string => Boolean(id)),
        ),
      ];
      for (const pid of affectedParents) {
        void invalidateNow(queryClient, tasksKeys.detail(pid));
        void invalidateNow(queryClient, tasksKeys.transitions(pid));
        void invalidateNow(queryClient, tasksKeys.actions(pid));
        queryClient.removeQueries({ queryKey: ['tasks', 'card-more-actions', pid] });
      }
      if (affectedParents.length > 0) {
        invalidateKanbanColumnsHolding(queryClient, affectedParents);
      }
      void invalidateNow(queryClient, tasksKeys.branchAll());
      void invalidateNow(queryClient, tasksKeys.listPages());
      void invalidateNow(queryClient, [...tasksKeys.all, 'search']);
    },
  });
}

/** Аргументы привязки подзадач: список ID или явный `{ parentId, taskIds }` (#1965). */
export type AttachSubtasksInput =
  readonly string[] | { parentId: string; taskIds: readonly string[] };

/**
 * Привязка одной или нескольких существующих задач как подзадач `parentId` (#1965):
 * отправляет `PATCH /tasks/:childId { parentId }` строго последовательно (concurrency = 1,
 * чтобы не выжечь пул PostgreSQL на глобальном `lockTree`) и использует явный `parentId`
 * из аргументов вызова (либо фиксирует `defaultParentId` в `onMutate`).
 */
export function useAttachSubtasks(defaultParentId: string) {
  const queryClient = useQueryClient();
  const resolveInput = (input: AttachSubtasksInput) =>
    Array.isArray(input)
      ? { targetParentId: defaultParentId, taskIds: input }
      : {
          targetParentId: (input as { parentId: string; taskIds: readonly string[] }).parentId,
          taskIds: (input as { parentId: string; taskIds: readonly string[] }).taskIds,
        };

  return useMutation({
    mutationFn: async (input: AttachSubtasksInput) => {
      const { targetParentId, taskIds } = resolveInput(input);
      let okCount = 0;
      let firstError: unknown;
      for (const childId of taskIds) {
        try {
          await api<TaskListItem>(`/tasks/${childId}`, {
            method: 'PATCH',
            body: { parentId: targetParentId },
          });
          okCount += 1;
        } catch (error) {
          if (firstError === undefined) firstError = error;
        }
      }
      return { sourceParentId: targetParentId, okCount, total: taskIds.length, firstError };
    },
    onMutate: (input) => ({ sourceParentId: resolveInput(input).targetParentId }),
    onSuccess: ({ okCount, total, firstError }) => {
      if (okCount === total) {
        toast.success(
          okCount === 1
            ? ui.tasks.hierarchy.subtaskAttachedOne
            : `${ui.tasks.hierarchy.subtaskAttachedMany} ${okCount}`,
        );
      } else if (okCount > 0) {
        toast.warning(`${ui.tasks.hierarchy.subtaskAttachPartial} ${total - okCount}`, {
          description: reparentErrorMessage(firstError),
        });
      } else {
        toast.error(reparentErrorMessage(firstError));
      }
    },
    onSettled: (data, _error, _vars, context) => {
      const sourceParentId = data?.sourceParentId ?? context?.sourceParentId ?? defaultParentId;
      queryClient.removeQueries({ queryKey: ['tasks', 'card-more-actions', sourceParentId] });
      invalidateAllTasksNow(queryClient);
      void invalidateNow(queryClient, projectsKeys.structures());
    },
  });
}

/** Добавление одной или нескольких связей к задаче `taskId` (`POST /tasks/:id/relations`, #1965). */
export function useAddTaskRelations(taskId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      toTaskIds,
      kind,
    }: {
      toTaskIds: readonly string[];
      kind: TaskRelationKind;
    }) => {
      const sourceTaskId = taskId;
      let lastPage: Paginated<TaskRelation> | null = null;
      let okCount = 0;
      let firstError: unknown;
      for (const toTaskId of toTaskIds) {
        try {
          lastPage = await api<Paginated<TaskRelation>>(`/tasks/${sourceTaskId}/relations`, {
            method: 'POST',
            body: { toTaskId, kind },
          });
          okCount += 1;
        } catch (error) {
          if (firstError === undefined) firstError = error;
        }
      }
      if (okCount === 0 && firstError !== undefined) throw firstError;
      return { sourceTaskId, lastPage, okCount, total: toTaskIds.length, firstError };
    },
    onSuccess: ({ sourceTaskId, lastPage, okCount, total, firstError }, vars) => {
      if (lastPage) {
        const relKey = tasksKeys.relations(sourceTaskId);
        queryClient.setQueryData(relKey, lastPage);
        // Метка недавнего обновления гасит лишний рефетч от WS-эха собственного `task.relation_changed`.
        stampRecentInvalidation(relKey);
      }
      if (okCount === total) {
        toast.success(
          okCount === 1
            ? ui.tasks.hierarchy.relationAddedOne
            : `${ui.tasks.hierarchy.relationAddedMany} ${okCount}`,
        );
      } else {
        toast.warning(`${ui.tasks.hierarchy.subtaskAttachPartial} ${total - okCount}`, {
          description: reparentErrorMessage(firstError),
        });
      }
      for (const otherId of vars.toTaskIds) {
        void invalidateNow(queryClient, tasksKeys.relations(otherId));
        void invalidateNow(queryClient, tasksKeys.history(otherId));
      }
      void invalidateNow(queryClient, tasksKeys.history(sourceTaskId));
    },
    onError: (error) => {
      toast.error(reparentErrorMessage(error));
    },
  });
}

/** Оптимистичное удаление связи задачи (`DELETE /tasks/:id/relations/:relationId`, I4, #1965). */
export function useRemoveTaskRelation(taskId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ relationId }: { relationId: string; otherTaskId?: string }) =>
      api<void>(`/tasks/${taskId}/relations/${relationId}`, { method: 'DELETE' }),
    onMutate: async ({ relationId }) => {
      const sourceTaskId = taskId;
      await queryClient.cancelQueries({ queryKey: tasksKeys.relations(sourceTaskId) });
      const previous = queryClient.getQueryData<Paginated<TaskRelation>>(
        tasksKeys.relations(sourceTaskId),
      );
      if (previous) {
        queryClient.setQueryData<Paginated<TaskRelation>>(tasksKeys.relations(sourceTaskId), {
          ...previous,
          items: previous.items.filter((item) => item.id !== relationId),
        });
      }
      return { previous, sourceTaskId };
    },
    onError: (error, _vars, context) => {
      const sourceTaskId = context?.sourceTaskId ?? taskId;
      if (context?.previous) {
        queryClient.setQueryData(tasksKeys.relations(sourceTaskId), context.previous);
      }
      toast.error(reparentErrorMessage(error));
    },
    onSuccess: (_data, vars, context) => {
      const sourceTaskId = context?.sourceTaskId ?? taskId;
      toast.success(ui.tasks.hierarchy.relationRemoved);
      void invalidateNow(queryClient, tasksKeys.history(sourceTaskId));
      if (vars.otherTaskId) {
        void invalidateNow(queryClient, tasksKeys.relations(vars.otherTaskId));
        void invalidateNow(queryClient, tasksKeys.history(vars.otherTaskId));
      }
    },
    onSettled: (_data, _error, _vars, context) => {
      const sourceTaskId = context?.sourceTaskId ?? taskId;
      void invalidateNow(queryClient, tasksKeys.relations(sourceTaskId));
    },
  });
}
