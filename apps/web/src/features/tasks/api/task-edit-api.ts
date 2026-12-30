import {
  useMutation,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';
import type {
  ErrorCode,
  Paginated,
  ProjectListItem,
  ProjectRef,
  TaskBulkBody,
  TaskBulkResult,
  TaskDetail,
  TaskListItem,
  TaskUpdateBody,
} from '@nodus/contracts';
import { errorMessages, ui } from '@nodus/contracts';
import { toast } from 'sonner';

import { api, ApiError } from '../../../shared/api-client.js';
import { projectsKeys } from '../../../shared/api/projects-list.js';
import {
  applyServerTask,
  publishTaskFace,
  restoreTaskOverlay,
} from '../../../shared/api/task-cache.js';
import {
  invalidateAfterTaskMutation,
  invalidateAllTasksNow,
  markStale,
} from '../../../shared/api/task-invalidate.js';
import { mapTaskInPages, tasksKeys } from '../../../shared/api/tasks-keys.js';
import { fieldLockedText } from '../../../shared/forms/field-lock-ui.js';
import { secretProjectMembersText } from '../../../shared/tasks/secret-project-members.js';

/** Правка полей карточки — подмножество PATCH без переноса по осям. */
export type TaskFieldsPatch = Partial<
  Pick<
    TaskUpdateBody,
    'title' | 'description' | 'priority' | 'deadline' | 'plannedMinutes' | 'projectId'
  >
> & {
  /** Причина правки закреплённого поля (#496): сервер требует 3..500. */
  lockReason?: string;
  /** Метаданные выбранного проекта для оптимистичного обновления кэша (I4, #1968); в HTTP body не уходит. */
  optimisticProject?: ProjectRef | null;
};

/** Извлекает краткую ссылку на проект из кэша справочника проектов, если не передана явно. */
function resolveOptimisticProject(
  queryClient: QueryClient,
  patch: TaskFieldsPatch,
): ProjectRef | null | undefined {
  if (patch.projectId === undefined) return undefined;
  if (patch.projectId === null) return null;
  if (patch.optimisticProject !== undefined) return patch.optimisticProject;
  const cached = queryClient.getQueryData<Paginated<ProjectListItem>>(projectsKeys.options());
  const found = cached?.items.find((entry) => entry.id === patch.projectId);
  if (!found) return undefined;
  return {
    id: found.id,
    code: found.code,
    name: found.name,
    color: found.color,
    visibility: found.visibility,
    accessible: true,
  };
}

/** Правка полей задачи (I4): значение меняется сразу везде, где задача видна
 *  — карточка, журналы и канбан-доски (оверлей досок, #1051), откат по
 *  снапшоту. Ответ сервера пишется в те же витрины; перезапрос — только
 *  того, что мутация не знает сама (кнопки-гейты, счётчики просрочки), доски
 *  и журнал догоняет одно эхо собственного события (#1051).
 *  Канон patterns.md: cancel → снапшот ВСЕХ патчимых кэшей → патч → откат
 *  всех. Журналов несколько (префикс listPages: «мои», «все доступные»,
 *  задачи проекта) — строка задачи патчится в каждом подгруженном; без
 *  cancel летящий рефеч журнала затирал бы оптимистичное значение старым. */
export function useUpdateTask(taskId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (patch: TaskFieldsPatch) => {
      const body: Record<string, unknown> = {};
      if (patch.title !== undefined) body.title = patch.title;
      if (patch.description !== undefined) body.description = patch.description;
      if (patch.priority !== undefined) body.priority = patch.priority;
      if (patch.deadline !== undefined) body.deadline = patch.deadline;
      if (patch.plannedMinutes !== undefined) body.plannedMinutes = patch.plannedMinutes;
      if (patch.projectId !== undefined) body.projectId = patch.projectId;
      if (patch.lockReason !== undefined) body.lockReason = patch.lockReason;
      return api<TaskListItem>(`/tasks/${taskId}`, { method: 'PATCH', body });
    },
    onMutate: async (patch) => {
      await Promise.all([
        queryClient.cancelQueries({ queryKey: tasksKeys.detail(taskId) }),
        queryClient.cancelQueries({ queryKey: tasksKeys.listPages() }),
      ]);
      const previous = queryClient.getQueryData<TaskDetail>(tasksKeys.detail(taskId));
      const previousPages = queryClient.getQueriesData<InfiniteData<Paginated<TaskListItem>>>({
        queryKey: tasksKeys.listPages(),
      });
      const resolvedProject = resolveOptimisticProject(queryClient, patch);
      const row = listPatch(patch, resolvedProject);
      const overlayToken = publishTaskFace(taskId, row);
      if (previous) {
        queryClient.setQueryData<TaskDetail>(
          tasksKeys.detail(taskId),
          applyDetailPatch(previous, patch, resolvedProject),
        );
      }
      queryClient.setQueriesData<InfiniteData<Paginated<TaskListItem>>>(
        { queryKey: tasksKeys.listPages() },
        (old) => mapTaskInPages(old, taskId, (t) => ({ ...t, ...row })),
      );
      return { previous, previousPages, overlayToken };
    },
    onError: (error, _patch, context) => {
      if (context?.previous) queryClient.setQueryData(tasksKeys.detail(taskId), context.previous);
      for (const [key, data] of context?.previousPages ?? []) {
        queryClient.setQueryData(key, data);
      }
      restoreTaskOverlay(context?.overlayToken);
      const domainMessage =
        error instanceof ApiError ? errorMessages[error.code as ErrorCode] : undefined;
      toast.error(
        secretProjectMembersText(error) ??
          fieldLockedText(error) ??
          domainMessage ??
          ui.common.saveError,
      );
    },
    onSuccess: (server, _patch, context) =>
      applyServerTask(queryClient, server, context?.overlayToken),
    onSettled: (_data, _error, patch) =>
      invalidateAfterTaskMutation(queryClient, taskId, {
        deadline: patch.deadline !== undefined,
        plannedMinutes: patch.plannedMinutes !== undefined,
        structure: patch.projectId !== undefined,
      }),
  });
}

/** Поля, которые оптимистично применяются к кэшу карточки `TaskDetail`. */
function applyDetailPatch(
  previous: TaskDetail,
  patch: TaskFieldsPatch,
  resolvedProject: ProjectRef | null | undefined,
): TaskDetail {
  const projectChanged =
    patch.projectId !== undefined && patch.projectId !== (previous.project?.id ?? null);
  return {
    ...previous,
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    ...(patch.description !== undefined ? { description: patch.description } : {}),
    ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
    ...(patch.deadline !== undefined ? { deadline: patch.deadline } : {}),
    ...(patch.plannedMinutes !== undefined ? { plannedMinutes: patch.plannedMinutes } : {}),
    ...(resolvedProject !== undefined
      ? {
          project: resolvedProject,
          ...(projectChanged ? { nodeId: null, nodeRef: null, nodePath: undefined } : {}),
        }
      : {}),
  };
}

/** Поля, которые есть и у строки журнала (описания/плана там нет). */
function listPatch(
  patch: TaskFieldsPatch,
  resolvedProject: ProjectRef | null | undefined,
): Partial<TaskListItem> {
  const out: Partial<TaskListItem> = {};
  if (patch.title !== undefined) out.title = patch.title;
  if (patch.priority !== undefined) out.priority = patch.priority;
  if (patch.deadline !== undefined) out.deadline = patch.deadline;
  if (resolvedProject !== undefined) out.project = resolvedProject;
  return out;
}

/** Каскад срока родителя (#311): подзадачи сдвигаются на тот же интервал —
 *  у каждой свой срок, поэтому не bulk «один срок всем», а PATCH на каждую;
 *  права проверяет сервер по каждой (чужую подзадачу не сдвинет). */
export function useShiftSubtaskDeadlines() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (items: { id: string; deadline: string }[]) => {
      const results = await Promise.allSettled(
        items.map((s) =>
          api<TaskListItem>(`/tasks/${s.id}`, { method: 'PATCH', body: { deadline: s.deadline } }),
        ),
      );
      return results.filter((r) => r.status === 'fulfilled').length;
    },
    onSuccess: (ok, items) => {
      if (ok === items.length) toast.success(ui.tasks.cascadeDone);
      else toast.error(`${ui.tasks.bulkSkipped} ${items.length - ok}`);
    },
    onSettled: () => invalidateAllTasksNow(queryClient),
  });
}

export {
  useDeleteTaskResult,
  useSaveTaskResult,
  useTaskResultsPages,
  useUpdateTaskResult,
} from './task-results-api.js';

/** Массовая операция журнала (до 100 задач): ответ — по каждой задаче,
 *  частичный успех — норма (права и гейты индивидуальны). */
export function useBulkTasks() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: TaskBulkBody) =>
      api<TaskBulkResult>('/tasks/bulk', { method: 'POST', body }),
    onSuccess: ({ results }, { action }) => {
      const ok = results.filter((r) => r.ok).length;
      const failed = results.length - ok;
      if (ok > 0) toast.success(`${ui.tasks.bulkDone} ${ok} ${ui.common.of} ${results.length}`);
      // Смена статуса пачкой идёт как «перетаскивание на доске»: переходы с окном
      // (причина, итог) и закрытыми условиями пропускаются — объясняем почему (#1445).
      if (failed > 0) {
        toast.error(
          `${ui.tasks.bulkSkipped} ${failed}`,
          action.kind === 'move_to_stage'
            ? { description: ui.tasks.bulkStageSkippedHint }
            : undefined,
        );
      }
    },
    onError: () => toast.error(ui.common.saveError),
    onSettled: () => {
      invalidateAllTasksNow(queryClient);
      void markStale(queryClient, projectsKeys.externalTaskMembersAll());
      void markStale(queryClient, projectsKeys.membersAll());
    },
  });
}

/** Удаление задачи (постановщик или task.manage_any; мягкое — подзадачи
 *  поднимаются к деду, чат задачи распускается, уведомления чистятся). */
export function useDeleteTask(taskId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api<void>(`/tasks/${taskId}`, { method: 'DELETE' }),
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: tasksKeys.detail(taskId) });
      toast.success(ui.tasks.deleted);
    },
    onError: () => toast.error(ui.common.saveError),
    onSettled: () => {
      invalidateAllTasksNow(queryClient);
      void markStale(queryClient, projectsKeys.externalTaskMembersAll());
      void markStale(queryClient, projectsKeys.membersAll());
    },
  });
}
