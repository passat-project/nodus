import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { QueryClientContext } from '@tanstack/react-query';
import { TASK_ATTACHMENT_LIMITS, ui, type TaskListItem } from '@nodus/contracts';

import { taskAttachmentErrorMessage, uploadTaskAttachment } from '../api/task-attachments-api.js';
import { invalidateKanbanColumnsHolding } from '../api/task-invalidate.js';
import {
  makePendingCreateFile,
  revokePendingCreateFiles,
  type PendingCreateFile,
} from './task-create-files.js';

/** Максимальное число параллельных загрузок при создании задачи. */
const CREATE_UPLOAD_CONCURRENCY = 2;

/**
 * Управление черновой очередью файлов в окне создания задачи (#495, Р2, §4c):
 * - валидация 200 МБ / 20 файлов до отправки;
 * - автоматический `URL.revokeObjectURL` при удалении, сбросе и размонтировании;
 * - пакетная загрузка после `POST /tasks` с `source='create'` (чат молчит);
 * - при частичном сбое хранит `createdTask` и позволяет повторить без дубля `POST /tasks`.
 */
export function useTaskCreateFiles() {
  const queryClient = useContext(QueryClientContext);
  const [files, setFiles] = useState<PendingCreateFile[]>([]);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [createdTask, setCreatedTask] = useState<TaskListItem | null>(null);
  const [uploading, setUploading] = useState(false);
  /** Фиксирует факт сбоя загрузки после создания задачи — чтобы после удаления упавших файлов показать спокойный баннер «Задача создана» + «Открыть задачу» без мигания на 100% успехе (#1969). */
  const [hadUploadFailure, setHadUploadFailure] = useState(false);

  const filesRef = useRef<PendingCreateFile[]>(files);
  filesRef.current = files;
  const mountedRef = useRef(true);
  const uploadAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      uploadAbortRef.current?.abort();
      uploadAbortRef.current = null;
      revokePendingCreateFiles(filesRef.current);
    };
  }, []);

  const addFiles = useCallback((incoming: readonly File[]) => {
    if (incoming.length === 0) return;
    let firstError: string | null = null;
    const accepted: PendingCreateFile[] = [];
    let available = TASK_ATTACHMENT_LIMITS.maxFiles - filesRef.current.length;

    for (const file of incoming) {
      if (file.size > TASK_ATTACHMENT_LIMITS.maxFileBytes) {
        if (!firstError) firstError = `${file.name}: ${ui.tasks.files.tooLarge}`;
        continue;
      }
      if (available <= 0) {
        if (!firstError) firstError = ui.tasks.files.limitReached;
        break;
      }
      accepted.push(makePendingCreateFile(file));
      available -= 1;
    }

    setInlineError(firstError);
    if (accepted.length > 0) {
      setFiles((prev) => [...prev, ...accepted]);
    }
  }, []);

  const removeFile = useCallback((localId: string) => {
    setFiles((prev) => {
      const target = prev.find((item) => item.localId === localId);
      if (target) revokePendingCreateFiles([target]);
      return prev.filter((item) => item.localId !== localId);
    });
    setInlineError(null);
  }, []);

  const reset = useCallback(() => {
    uploadAbortRef.current?.abort();
    uploadAbortRef.current = null;
    revokePendingCreateFiles(filesRef.current);
    filesRef.current = [];
    setFiles([]);
    setInlineError(null);
    setCreatedTask(null);
    setUploading(false);
    setHadUploadFailure(false);
  }, []);

  /** Загружает ожидающие/упавшие файлы в уже созданную задачу; возвращает true при 100% успехе. */
  const uploadToTask = useCallback(
    async (task: TaskListItem): Promise<boolean> => {
      const toUpload = filesRef.current.filter(
        (item) => item.status === 'pending' || item.status === 'error',
      );
      if (toUpload.length === 0) return true;

      uploadAbortRef.current?.abort();
      const controller = new AbortController();
      uploadAbortRef.current = controller;

      setUploading(true);
      setCreatedTask(task);
      setInlineError(null);
      setHadUploadFailure(false);

      let failedCount = 0;
      let uploadedCount = 0;
      let cursor = 0;

      const runWorker = async () => {
        while (cursor < toUpload.length && !controller.signal.aborted) {
          const entry = toUpload[cursor]!;
          cursor += 1;
          if (mountedRef.current && !controller.signal.aborted) {
            setFiles((prev) =>
              prev.map((item) =>
                item.localId === entry.localId
                  ? { ...item, status: 'uploading', progress: 0, error: undefined }
                  : item,
              ),
            );
          }
          try {
            await uploadTaskAttachment(task.id, entry.file, {
              source: 'create',
              signal: controller.signal,
              onProgress: (fraction) => {
                if (!mountedRef.current || controller.signal.aborted) return;
                const progress = Math.round(fraction * 100);
                setFiles((prev) => {
                  const target = prev.find((item) => item.localId === entry.localId);
                  if (!target || target.progress === progress) return prev;
                  return prev.map((item) =>
                    item.localId === entry.localId ? { ...item, progress } : item,
                  );
                });
              },
            });
            uploadedCount += 1;
            if (mountedRef.current && !controller.signal.aborted) {
              setFiles((prev) =>
                prev.map((item) =>
                  item.localId === entry.localId
                    ? { ...item, status: 'done', progress: 100 }
                    : item,
                ),
              );
            }
          } catch (error) {
            if (controller.signal.aborted) return;
            failedCount += 1;
            const message = taskAttachmentErrorMessage(error, ui.tasks.files.uploadError);
            if (mountedRef.current) {
              setFiles((prev) =>
                prev.map((item) =>
                  item.localId === entry.localId
                    ? { ...item, status: 'error', error: message }
                    : item,
                ),
              );
            }
          }
        }
      };

      const workers = Array.from(
        { length: Math.min(CREATE_UPLOAD_CONCURRENCY, toUpload.length) },
        () => runWorker(),
      );
      await Promise.all(workers);

      if (uploadAbortRef.current === controller) {
        uploadAbortRef.current = null;
      }
      if (uploadedCount > 0 && queryClient) {
        // Обновляем колонку канбана (в т.ч. по `task.stage`, если новая карточка ещё не успела прийти
        // от `useCreateTask.onSettled`), чтобы счётчик файлов появился без F5 (#1901).
        invalidateKanbanColumnsHolding(queryClient, [task.id], task.stage);
      }
      if (mountedRef.current && !controller.signal.aborted) {
        if (failedCount > 0) setHadUploadFailure(true);
        setUploading(false);
      }
      return !controller.signal.aborted && failedCount === 0;
    },
    [queryClient],
  );

  return {
    files,
    inlineError,
    createdTask,
    uploading,
    hadUploadFailure,
    addFiles,
    removeFile,
    reset,
    uploadToTask,
  };
}
