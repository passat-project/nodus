import { Paperclip, Plus } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { TASK_ATTACHMENT_LIMITS, ui, type TaskAttachment, type TaskDetail } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { toast } from 'sonner';

import {
  patchTaskDetailAttachment,
  taskAttachmentErrorMessage,
  uploadTaskAttachment,
  useDeleteTaskAttachment,
} from '../../../shared/api/task-attachments-api.js';
import { useViewerHost } from '../../../shared/files/viewer-host.js';
import type { ViewerTarget } from '../../../shared/files/viewer-store.js';
import { TaskFileTile } from '../../../shared/tasks/task-file-tile.js';

/** Элемент активной загрузки одного файла в карточке задачи (привязан к `taskId`). */
interface UploadingTaskFile {
  localId: string;
  taskId: string;
  name: string;
  mime: string;
  size: number;
  progress: number;
}

/** Максимальное число параллельных загрузок в одной пачке. */
const UPLOAD_CONCURRENCY = 2;

/** Собирает цель просмотрщика из вложения задачи. */
export function viewerTargetFromTaskAttachment(attachment: TaskAttachment): ViewerTarget {
  return {
    fileId: attachment.fileId,
    name: attachment.name,
    mime: attachment.mime,
    size: attachment.size,
    url: attachment.url,
    pdfUrl: attachment.pdfUrl,
    previewKind: attachment.previewKind,
  };
}

/** Определяет, можно ли безопасно рендерить прямую миниатюру <img> в плитке (≤10 МБ). */
export function shouldRenderImageThumb(
  attachment: Pick<TaskAttachment, 'previewKind' | 'size'>,
): boolean {
  return (
    attachment.previewKind === 'image' &&
    attachment.size <= TASK_ATTACHMENT_LIMITS.imageThumbMaxBytes
  );
}

/**
 * Хук пакетной загрузки файлов карточки задачи (#495):
 * проверяет лимиты (200 МБ и 20 файлов), шлёт файлы с общим `batchId` и
 * прогрессом XHR (concurrency 2), мгновенно патчит `TaskDetail.attachments`.
 */
export function useTaskFileUploader(task: TaskDetail) {
  const queryClient = useQueryClient();
  const [uploads, setUploads] = useState<UploadingTaskFile[]>([]);
  const mountedRef = useRef(true);
  const controllersRef = useRef<Set<AbortController>>(new Set());
  const taskUploads = useMemo(
    () => uploads.filter((item) => item.taskId === task.id),
    [uploads, task.id],
  );
  const existingCountRef = useRef(task.attachments.length);
  existingCountRef.current = task.attachments.length;
  const uploadingCountRef = useRef(0);
  uploadingCountRef.current = taskUploads.length;

  useEffect(() => {
    mountedRef.current = true;
    const controllers = controllersRef.current;
    return () => {
      mountedRef.current = false;
      for (const controller of controllers) controller.abort();
      controllers.clear();
    };
  }, []);

  const uploadFiles = useCallback(
    (incoming: readonly File[]) => {
      if (!task.access.canUploadAttachments || incoming.length === 0) return;

      const originTaskId = task.id;
      const valid: File[] = [];
      let available =
        TASK_ATTACHMENT_LIMITS.maxFiles - existingCountRef.current - uploadingCountRef.current;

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

      const batchId = crypto.randomUUID();
      const entries = valid.map((file) => ({
        localId: crypto.randomUUID(),
        file,
      }));
      const controller = new AbortController();
      controllersRef.current.add(controller);

      setUploads((prev) => [
        ...prev,
        ...entries.map(({ localId, file }) => ({
          localId,
          taskId: originTaskId,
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
            const created = await uploadTaskAttachment(originTaskId, current.file, {
              source: 'card',
              batchId,
              signal: controller.signal,
              onProgress: (fraction) => {
                if (!mountedRef.current || controller.signal.aborted) return;
                const percent = Math.round(fraction * 100);
                setUploads((prev) => {
                  const target = prev.find((item) => item.localId === current.localId);
                  if (!target || target.progress === percent) return prev;
                  return prev.map((item) =>
                    item.localId === current.localId ? { ...item, progress: percent } : item,
                  );
                });
              },
            });
            patchTaskDetailAttachment(queryClient, originTaskId, created);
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

      const workers = Array.from({ length: Math.min(UPLOAD_CONCURRENCY, entries.length) }, () =>
        runWorker(),
      );
      void Promise.all(workers).finally(() => {
        controllersRef.current.delete(controller);
      });
    },
    [queryClient, task.access.canUploadAttachments, task.id],
  );

  return { uploads: taskUploads, uploadFiles };
}

/**
 * Единый блок «Файлы» карточки задачи прямо под описанием (#495, В5, В9):
 * - 0 файлов без права / закрытая задача → не рендерится (0 высоты);
 * - 0 файлов + право → тихая кнопка «Прикрепить файл»;
 * - ≥1 файл → единый аккуратный блок с компактной шапкой «📎 Файлы · N» + «+» справа
 *   и сеткой одинаковых квадратных плиток `TaskFileTile` (`96×96`) с «×» слева сверху
 *   и меню «⋯» справа сверху внутри контура каждой плитки.
 */
export function TaskFilesBlock({
  task,
  uploads,
  onPickFiles,
  onFileRemoved,
}: {
  task: TaskDetail;
  /** Активные загрузки этой карточки (управляются родителем ради общей drop-зоны с описанием). */
  uploads: readonly UploadingTaskFile[];
  /** Выбор новых файлов через кнопку или drop. */
  onPickFiles: (files: File[]) => void;
  /** Колбэк после успешного удаления — закрывает открытую вкладку файла. */
  onFileRemoved?: (fileId: string) => void;
}) {
  const viewer = useViewerHost();
  const remove = useDeleteTaskAttachment(task.id, onFileRemoved);
  const inputRef = useRef<HTMLInputElement>(null);
  const canUpload = task.access.canUploadAttachments;
  const files = task.attachments;
  const totalCount = files.length + uploads.length;
  const canAddMore = canUpload && totalCount < TASK_ATTACHMENT_LIMITS.maxFiles;

  if (totalCount === 0 && !canUpload) return null;

  return (
    <div data-slot="task-files-block" className="mt-3 min-w-0">
      <input
        ref={inputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(event) => {
          const picked = Array.from(event.target.files ?? []);
          if (picked.length > 0) onPickFiles(picked);
          event.target.value = '';
        }}
      />

      {totalCount === 0 ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-ml-2 text-muted-foreground hover:text-foreground"
          onClick={() => inputRef.current?.click()}
        >
          <Paperclip className="size-4" strokeWidth={1.75} data-icon="inline-start" />
          {ui.tasks.files.attach}
        </Button>
      ) : (
        <div className="min-w-0">
          {/* Компактная шапка блока файлов без внешней рамки — в едином тоне карточки */}
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5 text-sm font-medium text-foreground">
              <Paperclip className="size-4 shrink-0 text-primary" strokeWidth={1.75} />
              <span>{ui.tasks.files.title}</span>
              <span className="font-mono text-xs font-normal text-muted-foreground tabular-nums">
                {totalCount}
              </span>
            </div>
            {canAddMore ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={ui.tasks.files.addMore}
                title={ui.tasks.files.addMore}
                className="text-muted-foreground hover:text-foreground"
                onClick={() => inputRef.current?.click()}
              >
                <Plus className="size-4" strokeWidth={1.75} />
              </Button>
            ) : null}
          </div>

          {/* Сетка одинаковых квадратных плиток файлов */}
          <div className="flex flex-wrap items-start gap-2">
            {files.map((file) => (
              <TaskFileTile
                key={file.id}
                size="md"
                name={file.name}
                mime={file.mime}
                sizeBytes={file.size}
                thumbUrl={shouldRenderImageThumb(file) ? file.url : null}
                downloadUrl={file.url}
                uploadedByName={file.uploadedBy?.displayName ?? null}
                onOpen={() => viewer.open(viewerTargetFromTaskAttachment(file))}
                onRemove={
                  file.canDelete
                    ? () => remove.mutate({ attachmentId: file.id, fileId: file.fileId })
                    : undefined
                }
              />
            ))}

            {uploads.map((item) => (
              <TaskFileTile
                key={item.localId}
                size="md"
                name={item.name}
                mime={item.mime}
                sizeBytes={item.size}
                thumbUrl={null}
                status="uploading"
                progress={item.progress}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
