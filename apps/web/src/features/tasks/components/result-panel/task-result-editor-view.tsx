import { lazy, Suspense, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { TASK_ATTACHMENT_LIMITS, ui, type TaskDetail, type TaskResult } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { toast } from 'sonner';

import { FileDropOverlay, useFileDrop } from '../../../../shared/chat/feed-dropzone.js';
import { useViewerHost } from '../../../../shared/files/viewer-host.js';
import { TaskFileTile } from '../../../../shared/tasks/task-file-tile.js';
import { useSaveTaskResult, useUpdateTaskResult } from '../../api/task-results-api.js';
import { useResultFileUploader } from './use-result-file-uploader.js';

/** Ленивая загрузка Tiptap-редактора результата (не раздувает стартовый чанк). */
const LazyTaskResultRichEditor = lazy(() =>
  import('./task-result-rich-editor.js').then((m) => ({ default: m.TaskResultRichEditor })),
);

/**
 * Тело парящей панели «Добавить результат» / «Редактировать результат» (#1848):
 * - визуальный редактор с `@упоминаниями`, списками и форматированием;
 * - прямое прикрепление файлов (скрепка, drag-and-drop на панель, `Ctrl+V`);
 * - предпросмотр и прогресс загрузки файловых плиток;
 * - закреплённый подвал с кнопками «Отмена» и «Сохранить».
 */
export function TaskResultEditorView({
  task,
  conversationId,
  editingResult,
  onDirtyChange,
  cleanupRef,
  onDone,
  onCancel,
}: {
  task: TaskDetail;
  conversationId?: string;
  /** Передаётся в режиме редактирования существующего итога; `undefined` — создание нового. */
  editingResult?: TaskResult;
  /** Сообщает хост-панели о наличии несохранённых данных (защита от случайного закрытия). */
  onDirtyChange?: (dirty: boolean) => void;
  /** Ссылка для очистки временных черновых файлов после подтверждённого сброса черновика (#1968). */
  cleanupRef?: MutableRefObject<() => void>;
  onDone: () => void;
  onCancel: () => void;
}) {
  const viewer = useViewerHost();
  const save = useSaveTaskResult(task.id);
  const update = useUpdateTaskResult(task.id);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [text, setText] = useState(editingResult?.text ?? '');
  const canAttach = task.access.canUploadAttachments;
  const { files, uploads, uploadFiles, removeFile, markCommitted, abortAndCleanup } =
    useResultFileUploader(task.id, canAttach, editingResult?.files);

  const isDirty =
    text !== (editingResult?.text ?? '') ||
    uploads.length > 0 ||
    files.some((f) => f.ephemeral) ||
    files.length !== (editingResult?.files?.length ?? 0);

  useEffect(() => {
    onDirtyChange?.(isDirty);
    return () => onDirtyChange?.(false);
  }, [isDirty, onDirtyChange]);

  if (cleanupRef) cleanupRef.current = abortAndCleanup;

  const fileDrop = useFileDrop(uploadFiles, !canAttach);

  const handleCancel = () => {
    // Если хост передал `cleanupRef`, он сам запросит подтверждение при dirty и очистит файлы;
    // при автономном использовании (без хоста) очищаем файлы сразу.
    if (!cleanupRef) abortAndCleanup();
    onCancel();
  };

  const hasMessages = (editingResult?.messageIds.length ?? 0) > 0;
  const hasContent = text.trim().length > 0 || files.length > 0 || hasMessages;
  const isSubmitting = save.isPending || update.isPending;
  const isBusy = isSubmitting || uploads.length > 0;
  const overLimit = text.length > 5000;

  const handleSubmit = () => {
    if (isBusy || overLimit) return;
    if (!hasContent) {
      toast.error(ui.tasks.resultEmptyError);
      return;
    }
    const fileIds = files.map((f) => f.fileId);
    if (editingResult) {
      update.mutate(
        { resultId: editingResult.id, body: { text: text.trim(), fileIds } },
        {
          onSuccess: () => {
            markCommitted();
            onDone();
          },
        },
      );
      return;
    }
    save.mutate(
      { text: text.trim(), fileIds },
      {
        onSuccess: () => {
          markCommitted();
          onDone();
        },
      },
    );
  };

  const filesStrip =
    files.length > 0 || uploads.length > 0 ? (
      <div className="flex flex-wrap items-start gap-2 border-t border-border/60 bg-muted/15 px-3 py-2.5">
        {files.map((file) => {
          const isThumb =
            file.previewKind === 'image' && file.size <= TASK_ATTACHMENT_LIMITS.imageThumbMaxBytes;
          return (
            <TaskFileTile
              key={file.fileId}
              size="sm"
              name={file.name}
              mime={file.mime}
              sizeBytes={file.size}
              thumbUrl={isThumb ? file.url : null}
              downloadUrl={file.url}
              onOpen={() =>
                viewer.open({
                  fileId: file.fileId,
                  name: file.name,
                  mime: file.mime,
                  size: file.size,
                  url: file.url,
                  pdfUrl: file.pdfUrl,
                  previewKind: file.previewKind,
                })
              }
              onRemove={() => removeFile(file)}
            />
          );
        })}
        {uploads.map((item) => (
          <TaskFileTile
            key={item.localId}
            size="sm"
            name={item.name}
            mime={item.mime}
            sizeBytes={item.size}
            thumbUrl={null}
            status="uploading"
            progress={item.progress}
          />
        ))}
      </div>
    ) : null;

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col"
      onDragEnter={(e) => {
        e.stopPropagation();
        fileDrop.handlers.onDragEnter?.(e);
      }}
      onDragOver={(e) => {
        e.stopPropagation();
        fileDrop.handlers.onDragOver?.(e);
      }}
      onDragLeave={(e) => {
        e.stopPropagation();
        fileDrop.handlers.onDragLeave?.(e);
      }}
      onDrop={(e) => {
        e.stopPropagation();
        fileDrop.handlers.onDrop?.(e);
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(event) => {
          const picked = Array.from(event.target.files ?? []);
          if (picked.length > 0) uploadFiles(picked);
          event.target.value = '';
        }}
      />

      <div className="flex min-h-0 flex-1 flex-col px-3 py-3 @min-[480px]:px-5">
        <Suspense fallback={<Skeleton className="min-h-48 w-full flex-1 rounded-xl" />}>
          <LazyTaskResultRichEditor
            value={text}
            onChange={setText}
            conversationId={conversationId}
            placeholder={ui.tasks.resultPlaceholder}
            autoFocus
            maxLength={5000}
            canAttachFiles={canAttach}
            onPickFilesClick={() => fileInputRef.current?.click()}
            onPasteFiles={canAttach ? uploadFiles : undefined}
            onSubmitShortcut={handleSubmit}
            footer={filesStrip}
          />
        </Suspense>
      </div>

      <FileDropOverlay active={fileDrop.active} label={ui.tasks.resultDropFilesTitle} />

      <div className="flex h-14 shrink-0 items-center justify-end gap-2 border-t border-border px-3 @min-[480px]:px-5">
        <Button type="button" variant="ghost" onClick={handleCancel} disabled={isSubmitting}>
          {ui.common.cancel}
        </Button>
        <Button type="button" onClick={handleSubmit} disabled={isBusy || !hasContent || overLimit}>
          {ui.common.save}
        </Button>
      </div>
    </div>
  );
}
