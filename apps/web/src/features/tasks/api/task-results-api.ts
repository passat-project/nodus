import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
import {
  errorMessages,
  ui,
  type ErrorCode,
  type Paginated,
  type TaskDetail,
  type TaskResult,
  type TaskResultCreateBody,
  type TaskResultDeleteResponse,
  type TaskResultUpdateBody,
} from '@nodus/contracts';
import { toast } from 'sonner';

import { api, ApiError } from '../../../shared/api-client.js';
import { tasksKeys } from '../../../shared/api/tasks-keys.js';

/** Размер страницы истории итогов задачи (без потолка 50 — догружается курсором, #1848). */
const RESULTS_PAGE_LIMIT = 50;

/** Возвращает человекочитаемое сообщение об ошибке операции с результатом задачи. */
function resultErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    const known = errorMessages[error.code as ErrorCode];
    if (known) return known;
  }
  return fallback;
}

/** Бесконечный список всех живых итогов задачи (новые сверху, курсорная пагинация, #1848). */
export function useTaskResultsPages(taskId: string, enabled = true) {
  return useInfiniteQuery({
    queryKey: tasksKeys.results(taskId),
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ limit: String(RESULTS_PAGE_LIMIT) });
      if (pageParam) params.set('cursor', pageParam);
      return api<Paginated<TaskResult>>(`/tasks/${taskId}/results?${params.toString()}`);
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled,
  });
}

/** Добавление новой записи результата задачи (с текстом, файлами и/или сообщениями чата). */
export function useSaveTaskResult(taskId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: TaskResultCreateBody) =>
      api<TaskResult>(`/tasks/${taskId}/results`, { method: 'POST', body }),
    onSuccess: (result) => {
      queryClient.setQueryData<TaskDetail>(tasksKeys.detail(taskId), (old) =>
        old ? { ...old, result, resultsCount: (old.resultsCount ?? 0) + 1 } : old,
      );
      queryClient.setQueryData<InfiniteData<Paginated<TaskResult>>>(
        tasksKeys.results(taskId),
        (old) => {
          if (!old || old.pages.length === 0) return old;
          const [first, ...rest] = old.pages;
          if (!first || first.items.some((item) => item.id === result.id)) return old;
          return {
            ...old,
            pages: [{ ...first, items: [result, ...first.items] }, ...rest],
          };
        },
      );
      toast.success(ui.tasks.resultSaved);
    },
    onError: (error) => toast.error(resultErrorMessage(error, ui.common.saveError)),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: tasksKeys.detail(taskId) });
      void queryClient.invalidateQueries({ queryKey: tasksKeys.results(taskId) });
      void queryClient.invalidateQueries({ queryKey: tasksKeys.transitions(taskId) });
      void queryClient.invalidateQueries({ queryKey: tasksKeys.actions(taskId) });
    },
  });
}

/** Редактирование существующего результата задачи (#1848). */
export function useUpdateTaskResult(taskId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ resultId, body }: { resultId: string; body: TaskResultUpdateBody }) =>
      api<TaskResult>(`/tasks/${taskId}/results/${resultId}`, { method: 'PATCH', body }),
    onSuccess: (updated) => {
      queryClient.setQueryData<TaskDetail>(tasksKeys.detail(taskId), (old) =>
        old && old.result?.id === updated.id ? { ...old, result: updated } : old,
      );
      queryClient.setQueryData<InfiniteData<Paginated<TaskResult>>>(
        tasksKeys.results(taskId),
        (old) =>
          old
            ? {
                ...old,
                pages: old.pages.map((page) => ({
                  ...page,
                  items: page.items.map((item) => (item.id === updated.id ? updated : item)),
                })),
              }
            : old,
      );
      toast.success(ui.tasks.resultUpdated);
    },
    onError: (error) => toast.error(resultErrorMessage(error, ui.common.saveError)),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: tasksKeys.detail(taskId) });
      void queryClient.invalidateQueries({ queryKey: tasksKeys.results(taskId) });
      void queryClient.invalidateQueries({ queryKey: tasksKeys.transitions(taskId) });
      void queryClient.invalidateQueries({ queryKey: tasksKeys.actions(taskId) });
    },
  });
}

/** Удаление записи результата задачи (I4: оптимистично убирает запись из списка, откат при ошибке, #1848). */
export function useDeleteTaskResult(taskId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (resultId: string) =>
      api<TaskResultDeleteResponse>(`/tasks/${taskId}/results/${resultId}`, { method: 'DELETE' }),
    onMutate: async (resultId) => {
      await Promise.all([
        queryClient.cancelQueries({ queryKey: tasksKeys.detail(taskId) }),
        queryClient.cancelQueries({ queryKey: tasksKeys.results(taskId) }),
      ]);
      const previousDetail = queryClient.getQueryData<TaskDetail>(tasksKeys.detail(taskId));
      const previousResults = queryClient.getQueryData<InfiniteData<Paginated<TaskResult>>>(
        tasksKeys.results(taskId),
      );
      let nextLatestFromList: TaskResult | null | undefined;
      if (previousResults) {
        const nextPages = previousResults.pages.map((page) => ({
          ...page,
          items: page.items.filter((item) => item.id !== resultId),
        }));
        nextLatestFromList = nextPages.flatMap((page) => page.items)[0] ?? null;
        queryClient.setQueryData<InfiniteData<Paginated<TaskResult>>>(tasksKeys.results(taskId), {
          ...previousResults,
          pages: nextPages,
        });
      }
      if (previousDetail) {
        const nextCount = Math.max(0, (previousDetail.resultsCount ?? 1) - 1);
        const nextResult =
          previousDetail.result?.id === resultId
            ? nextLatestFromList !== undefined
              ? nextLatestFromList
              : null
            : previousDetail.result;
        queryClient.setQueryData<TaskDetail>(tasksKeys.detail(taskId), {
          ...previousDetail,
          result: nextResult,
          resultsCount: nextCount,
        });
      }
      return { previousDetail, previousResults };
    },
    onError: (error, _resultId, context) => {
      if (context?.previousDetail) {
        queryClient.setQueryData(tasksKeys.detail(taskId), context.previousDetail);
      }
      if (context?.previousResults) {
        queryClient.setQueryData(tasksKeys.results(taskId), context.previousResults);
      }
      toast.error(resultErrorMessage(error, ui.common.saveError));
    },
    onSuccess: (response) => {
      queryClient.setQueryData<TaskDetail>(tasksKeys.detail(taskId), (old) =>
        old ? { ...old, result: response.result, resultsCount: response.resultsCount } : old,
      );
      toast.success(ui.tasks.resultDeleted);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: tasksKeys.detail(taskId) });
      void queryClient.invalidateQueries({ queryKey: tasksKeys.results(taskId) });
      void queryClient.invalidateQueries({ queryKey: tasksKeys.transitions(taskId) });
      void queryClient.invalidateQueries({ queryKey: tasksKeys.actions(taskId) });
    },
  });
}
