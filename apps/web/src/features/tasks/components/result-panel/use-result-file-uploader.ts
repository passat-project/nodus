import { useCallback, useEffect, useRef, useState } from 'react';
import { TASK_ATTACHMENT_LIMITS, ui, type TaskResultFile } from '@nodus/contracts';
import { toast } from 'sonner';

import {
  deleteTaskAttachment,
  taskAttachmentErrorMessage,
  uploadTaskAttachment,
} from '../../../../shared/api/task-attachments-api.js';

/** Локальное состояние загружаемого файла в форме добавления/правки итога. */
export interface UploadingResultFile {
  localId: string;
  name: string;
  mime: string;
  size: number;
  progress: number;
}

/** Прикреплённый файл в черновике итога (уже сохранённый ранее или свежезагруженный в текущей форме). */
export interface DraftResultFile {
  attachmentId: string;
  fileId: string;
  name: string;
  mime: string;
  size: number;
  previewKind: TaskResultFile['previewKind'];
  url: string;
  pdfUrl: string | null;
  /** true — файл загружен в этой сессии формы и ещё не сохранён в итог (при удалении/отмене подчищается). */
  ephemeral: boolean;
}

/** Хук загрузки, отслеживания прогресса и очистки черновых файлов результата задачи (#1848). */
export function useResultFileUploader(
  taskId: string,
  canAttach: boolean,
  initialFiles: readonly TaskResultFile[] | undefined,
) {
  const mountedRef = useRef(true);
  const committedRef = useRef(false);
  const cleanedIdsRef = useRef<Set<string>>(new Set());
  const controllersRef = useRef<Set<AbortController>>(new Set());

  const [files, setFiles] = useState<DraftResultFile[]>(() =>
    (initialFiles ?? []).map((f) => ({
      attachmentId: f.id,
      fileId: f.fileId,
      name: f.name,
      mime: f.mime,
      size: f.size,
      previewKind: f.previewKind,
      url: f.url,
      pdfUrl: f.pdfUrl,
      ephemeral: false,
    })),
  );
  const [uploads, setUploads] = useState<UploadingResultFile[]>([]);

  const filesRef = useRef(files);
  filesRef.current = files;
  const filesCountRef = useRef(files.length);
  filesCountRef.current = files.length;
  const uploadsCountRef = useRef(uploads.length);
  uploadsCountRef.current = uploads.length;

  /** Отправляет DELETE для несохранённых черновых файлов без дублирования запросов. */
  const cleanupEphemeralFiles = useCallback(
    (list: readonly DraftResultFile[]) => {
      for (const file of list) {
        if (!file.ephemeral || cleanedIdsRef.current.has(file.attachmentId)) continue;
        cleanedIdsRef.current.add(file.attachmentId);
        void deleteTaskAttachment(taskId, file.attachmentId).catch(() => undefined);
      }
    },
    [taskId],
  );

  useEffect(() => {
    mountedRef.current = true;
    const controllers = controllersRef.current;
    return () => {
      mountedRef.current = false;
      for (const ctrl of controllers) ctrl.abort();
      controllers.clear();
      // Если редактор размонтирован без сохранения (`×`, `←`, `Escape`, смена задачи/панели) —
      // подчищаем загруженные в этой сессии черновые файлы, чтобы не плодить сироты (#1848).
      if (!committedRef.current) {
        cleanupEphemeralFiles(filesRef.current);
      }
    };
  }, [cleanupEphemeralFiles]);

  const uploadFiles = useCallback(
    (incoming: readonly File[]) => {
      if (!canAttach || incoming.length === 0) return;

      const valid: File[] = [];
      let available =
        TASK_ATTACHMENT_LIMITS.maxResultFiles - filesCountRef.current - uploadsCountRef.current;

      for (const file of incoming) {
        if (file.size > TASK_ATTACHMENT_LIMITS.maxFileBytes) {
          toast.error(`${file.name}: ${ui.tasks.files.tooLarge}`);
          continue;
        }
        if (available <= 0) {
          toast.error(ui.tasks.files.limitReached);
          break;
        }
        valid.push(file);
        available -= 1;
      }
      if (valid.length === 0) return;

      const entries = valid.map((file) => ({ localId: crypto.randomUUID(), file }));
      const controller = new AbortController();
      controllersRef.current.add(controller);

      setUploads((prev) => [
        ...prev,
        ...entries.map(({ localId, file }) => ({
          localId,
          name: file.name,
          mime: file.type || 'application/octet-stream',
          size: file.size,
          progress: 0,
        })),
      ]);

      let cursor = 0;
      const runWorker = async () => {
        while (cursor < entries.length && !controller.signal.aborted) {
          const current = entries[cursor]!;
          cursor += 1;
          try {
            const created = await uploadTaskAttachment(taskId, current.file, {
              source: 'result',
              signal: controller.signal,
              onProgress: (fraction) => {
                if (!mountedRef.current || controller.signal.aborted) return;
                const percent = Math.round(fraction * 100);
                setUploads((prev) =>
                  prev.map((item) =>
                    item.localId === current.localId ? { ...item, progress: percent } : item,
                  ),
                );
              },
            });
            if (mountedRef.current && !controller.signal.aborted) {
              setFiles((prev) => [
                ...prev,
                {
                  attachmentId: created.id,
                  fileId: created.fileId,
                  name: created.name,
                  mime: created.mime,
                  size: created.size,
                  previewKind: created.previewKind,
                  url: created.url,
                  pdfUrl: created.pdfUrl,
                  ephemeral: true,
                },
              ]);
            }
          } catch (error) {
            if (!controller.signal.aborted) {
              toast.error(
                `${current.file.name}: ${taskAttachmentErrorMessage(error, ui.tasks.files.uploadError)}`,
              );
            }
          } finally {
            if (mountedRef.current) {
              setUploads((prev) => prev.filter((item) => item.localId !== current.localId));
            }
          }
        }
      };

      const workers = Array.from({ length: Math.min(2, entries.length) }, () => runWorker());
      void Promise.all(workers).finally(() => controllersRef.current.delete(controller));
    },
    [canAttach, taskId],
  );

  const removeFile = useCallback(
    (file: DraftResultFile) => {
      setFiles((prev) => prev.filter((item) => item.fileId !== file.fileId));
      if (file.ephemeral && !cleanedIdsRef.current.has(file.attachmentId)) {
        cleanedIdsRef.current.add(file.attachmentId);
        void deleteTaskAttachment(taskId, file.attachmentId).catch(() => undefined);
      }
    },
    [taskId],
  );

  const markCommitted = useCallback(() => {
    committedRef.current = true;
  }, []);

  const abortAndCleanup = useCallback(() => {
    for (const ctrl of controllersRef.current) ctrl.abort();
    controllersRef.current.clear();
    cleanupEphemeralFiles(filesRef.current);
  }, [cleanupEphemeralFiles]);

  return { files, uploads, uploadFiles, removeFile, markCommitted, abortAndCleanup };
}
