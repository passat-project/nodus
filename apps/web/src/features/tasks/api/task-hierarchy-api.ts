import { useEffect, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  errorMessages,
  ui,
  type ErrorCode,
  type Paginated,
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
  invalidateNow,
  invalidateParentTaskGates,
} from '../../../shared/api/task-invalidate.js';
import { tasksKeys } from '../../../shared/api/tasks-keys.js';
import { fieldLockedText } from '../../../shared/forms/field-lock-ui.js';
import { secretProjectMembersText } from '../../../shared/tasks/secret-project-members.js';

/** Формирует человекочитаемое сообщение ошибки при смене родителя или привязке подзадачи. */
function reparentErrorMessage(error: unknown): string {
  const domain = error instanceof ApiError ? errorMessages[error.code as ErrorCode] : undefined;
  return secretProjectMembersText(error) ?? fieldLockedText(error) ?? domain ?? ui.common.saveError;
}

/**
 * Поиск доступных задач для большого окна выбора (`TaskPickerDialog`, #1965):
 * запрашивает `GET /tasks?scope=all` (сразу при открытии и при вводе с дебаунсом 180 мс),
 * чтобы получить полные строки `TaskListItem` со стадией, цветом, проектом и ответственным.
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
    queryFn: () => {
      const params = new URLSearchParams({
        scope: 'all',
        view: 'list',
        limit: '40',
      });
      if (debounced) params.set('search', debounced);
      if (projectId) params.set('projectId', projectId);
      return api<Paginated<TaskListItem>>(`/tasks?${params.toString()}`);
    },
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
  });
}

/**
 * Смена родителя или открепление задачи (`PATCH /tasks/:id { parentId }`, #1965):
 * обновляет кэш самой задачи, старого и нового родителя, веток, списков и структуры проекта.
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
    onError: (error) => {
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
      invalidateParentTaskGates(queryClient, vars.previousParentId);
      invalidateParentTaskGates(queryClient, vars.parentId);
      void invalidateNow(queryClient, tasksKeys.branchAll());
      void invalidateNow(queryClient, tasksKeys.listPages());
      void invalidateNow(queryClient, projectsKeys.structures());
    },
  });
}

/**
 * Привязка одной или нескольких существующих задач как подзадач `parentId` (#1965):
 * каждая задача перепривязывается через `PATCH /tasks/:childId { parentId }`,
 * чтобы сервер проверил права, циклы и перенёс ветку в проект/папку родителя.
 */
export function useAttachSubtasks(parentId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (taskIds: readonly string[]) => {
      const settled = await Promise.allSettled(
        taskIds.map((childId) =>
          api<TaskListItem>(`/tasks/${childId}`, { method: 'PATCH', body: { parentId } }),
        ),
      );
      const okCount = settled.filter((r) => r.status === 'fulfilled').length;
      const firstError = settled.find((r) => r.status === 'rejected') as
        PromiseRejectedResult | undefined;
      return { okCount, total: taskIds.length, firstError: firstError?.reason };
    },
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
    onSettled: () => {
      invalidateParentTaskGates(queryClient, parentId);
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
      let lastPage: Paginated<TaskRelation> | null = null;
      let okCount = 0;
      let firstError: unknown;
      for (const toTaskId of toTaskIds) {
        try {
          lastPage = await api<Paginated<TaskRelation>>(`/tasks/${taskId}/relations`, {
            method: 'POST',
            body: { toTaskId, kind },
          });
          okCount += 1;
        } catch (error) {
          if (firstError === undefined) firstError = error;
        }
      }
      if (okCount === 0 && firstError !== undefined) throw firstError;
      return { lastPage, okCount, total: toTaskIds.length, firstError };
    },
    onSuccess: ({ lastPage, okCount, total, firstError }, vars) => {
      if (lastPage) {
        queryClient.setQueryData(tasksKeys.relations(taskId), lastPage);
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
      void invalidateNow(queryClient, tasksKeys.history(taskId));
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
      await queryClient.cancelQueries({ queryKey: tasksKeys.relations(taskId) });
      const previous = queryClient.getQueryData<Paginated<TaskRelation>>(
        tasksKeys.relations(taskId),
      );
      if (previous) {
        queryClient.setQueryData<Paginated<TaskRelation>>(tasksKeys.relations(taskId), {
          ...previous,
          items: previous.items.filter((item) => item.id !== relationId),
        });
      }
      return { previous };
    },
    onError: (error, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(tasksKeys.relations(taskId), context.previous);
      }
      toast.error(reparentErrorMessage(error));
    },
    onSuccess: (_data, vars) => {
      toast.success(ui.tasks.hierarchy.relationRemoved);
      void invalidateNow(queryClient, tasksKeys.history(taskId));
      if (vars.otherTaskId) {
        void invalidateNow(queryClient, tasksKeys.relations(vars.otherTaskId));
        void invalidateNow(queryClient, tasksKeys.history(vars.otherTaskId));
      }
    },
    onSettled: () => {
      void invalidateNow(queryClient, tasksKeys.relations(taskId));
    },
  });
}

/** Возвращает человекочитаемую подпись типа связи с учётом направления (`out` / `in`). */
export function relationKindLabel(kind: TaskRelationKind, direction: 'out' | 'in'): string {
  const k = ui.tasks.hierarchy.relationKinds;
  switch (kind) {
    case 'relates':
      return k.relates;
    case 'blocks':
      return direction === 'out' ? k.blocks : k.blockedBy;
    case 'precedes':
      return direction === 'out' ? k.precedes : k.follows;
    case 'duplicates':
      return direction === 'out' ? k.duplicates : k.duplicatedBy;
  }
}

/** Собирает ID прямых и известных из кэша ветки подзадач/предков (помощник для `excludeIds`). */
export function collectTaskTreeIds(
  root:
    { id: string; children: readonly { id: string; children: readonly unknown[] }[] } | undefined,
  targetId: string,
): { descendants: Set<string>; ancestors: Set<string> } {
  const descendants = new Set<string>();
  const ancestors = new Set<string>();
  if (!root) return { descendants, ancestors };

  type BranchLike = { id: string; children: readonly BranchLike[] };

  const gatherDown = (node: BranchLike) => {
    for (const child of node.children) {
      descendants.add(child.id);
      gatherDown(child);
    }
  };

  const findAndTrace = (node: BranchLike, path: string[]): boolean => {
    if (node.id === targetId) {
      for (const id of path) ancestors.add(id);
      gatherDown(node);
      return true;
    }
    for (const child of node.children) {
      if (findAndTrace(child, [...path, node.id])) return true;
    }
    return false;
  };

  findAndTrace(root as BranchLike, []);
  return { descendants, ancestors };
}

/** Проверяет, запрещена ли смена родителя на уровне самой карточки (закрытая задача или недоступный проект). */
export function canReparentTaskDetail(task: TaskDetail): boolean {
  if (!task.access.canEdit) return false;
  if (task.stage.systemState === 'closed') return false;
  if (task.project?.accessible === false) return false;
  return true;
}
