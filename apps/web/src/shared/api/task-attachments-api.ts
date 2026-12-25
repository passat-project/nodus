import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import {
  errorMessages,
  ui,
  type ErrorCode,
  type TaskAttachment,
  type TaskAttachmentUploadSource,
  type TaskDetail,
} from '@nodus/contracts';
import { toast } from 'sonner';

import { ApiError, api, apiUpload } from '../api-client.js';
import { invalidateKanbanColumnsHolding } from './task-invalidate.js';
import { tasksKeys } from './tasks-keys.js';

/**
 * Клиент вложений карточки задачи (#495):
 * - загрузка по одному файлу через XHR с прогрессом (`POST /tasks/:id/attachments`);
 * - оптимистичное удаление с откатом при ошибке (I4, `DELETE /tasks/:id/attachments/:attachmentId`);
 * - немедленный патч кэша `tasksKeys.detail(taskId)` после успешной загрузки.
 * Живёт в `shared/api`, чтобы им пользовались и окно создания (`shared/tasks`), и карточка (`features/tasks`).
 */

/** Параметры загрузки одного вложения задачи. */
export interface UploadTaskAttachmentOptions {
  /** Контекст: при создании задачи чат молчит (`create`), в карточке пишет тихую строку (`card`). */
  source: TaskAttachmentUploadSource;
  /** Идентификатор пачки для склейки в одну тихую системную строку чата. */
  batchId?: string;
  /** Колбэк прогресса загрузки (0..1). */
  onProgress?: (fraction: number) => void;
  /** Сигнал отмены запроса. */
  signal?: AbortSignal;
}

/** Загружает один файл в задачу (поля `source`/`batchId` добавляются в FormData строго ДО файла). */
export function uploadTaskAttachment(
  taskId: string,
  file: File,
  options: UploadTaskAttachmentOptions,
): Promise<TaskAttachment> {
  const form = new FormData();
  form.append('source', options.source);
  if (options.batchId) {
    form.append('batchId', options.batchId);
  }
  form.append('file', file);
  return apiUpload<TaskAttachment>(`/tasks/${taskId}/attachments`, form, {
    onProgress: options.onProgress,
    signal: options.signal,
    mswBypassIfLive: 'tasks',
  });
}

/** Удаляет вложение из задачи (переводит файл в 30-дневную корзину). */
export function deleteTaskAttachment(taskId: string, attachmentId: string): Promise<void> {
  return api<void>(`/tasks/${taskId}/attachments/${attachmentId}`, { method: 'DELETE' });
}

/** Немедленно дописывает загруженное вложение в кэш `tasksKeys.detail(taskId)` и обновляет
 *  колонку канбана, содержащую задачу (счётчик `attachmentsCount`, #1901). */
export function patchTaskDetailAttachment(
  queryClient: QueryClient,
  taskId: string,
  attachment: TaskAttachment,
): void {
  queryClient.setQueryData<TaskDetail>(tasksKeys.detail(taskId), (prev) => {
    if (!prev) return prev;
    if (prev.attachments.some((item) => item.id === attachment.id)) return prev;
    const nextAttachments = [...prev.attachments, attachment];
    return {
      ...prev,
      attachments: nextAttachments,
      attachmentsCount: nextAttachments.length,
    };
  });
  invalidateKanbanColumnsHolding(queryClient, [taskId]);
}

/** Возвращает человекочитаемое сообщение об ошибке загрузки или удаления файла задачи. */
export function taskAttachmentErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    const known = errorMessages[error.code as ErrorCode];
    if (known) return known;
  }
  return fallback;
}

/**
 * Оптимистичная мутация удаления файла задачи (I4):
 * сразу убирает плитку из `TaskDetail.attachments`, при ошибке откатывает снимок и показывает тост.
 */
export function useDeleteTaskAttachment(taskId: string, onRemoved?: (fileId: string) => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ attachmentId }: { attachmentId: string; fileId: string }) =>
      deleteTaskAttachment(taskId, attachmentId),
    onMutate: async ({ attachmentId }) => {
      const detailKey = tasksKeys.detail(taskId);
      await queryClient.cancelQueries({ queryKey: detailKey });
      const previous = queryClient.getQueryData<TaskDetail>(detailKey);
      if (previous) {
        const nextAttachments = previous.attachments.filter((item) => item.id !== attachmentId);
        queryClient.setQueryData<TaskDetail>(detailKey, {
          ...previous,
          attachments: nextAttachments,
          attachmentsCount: nextAttachments.length,
        });
      }
      return { previous };
    },
    onError: (error, _variables, context) => {
      if (context?.previous) {
        queryClient.setQueryData(tasksKeys.detail(taskId), context.previous);
      }
      toast.error(taskAttachmentErrorMessage(error, ui.tasks.files.removeError));
    },
    onSuccess: (_data, variables) => {
      onRemoved?.(variables.fileId);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: tasksKeys.detail(taskId) });
      void queryClient.invalidateQueries({ queryKey: tasksKeys.history(taskId) });
      invalidateKanbanColumnsHolding(queryClient, [taskId]);
    },
  });
}
