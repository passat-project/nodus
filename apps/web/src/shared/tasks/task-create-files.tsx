import { Loader2, Plus, RotateCw } from 'lucide-react';
import { useRef } from 'react';
import { TASK_ATTACHMENT_LIMITS, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { TaskFileTile } from './task-file-tile.js';

/** Файл в очереди создания новой задачи (#495): превью `ObjectURL`, прогресс и ошибка. */
export interface PendingCreateFile {
  localId: string;
  file: File;
  /** Временная ссылка превью для изображений ≤10 МБ (освобождается через `URL.revokeObjectURL`). */
  previewUrl: string | null;
  status: 'pending' | 'uploading' | 'done' | 'error';
  progress: number;
  error?: string;
}

/** Создаёт запись очереди файла с безопасным `ObjectURL` только для фото ≤10 МБ. */
export function makePendingCreateFile(file: File): PendingCreateFile {
  const canThumb =
    file.type.startsWith('image/') && file.size <= TASK_ATTACHMENT_LIMITS.imageThumbMaxBytes;
  return {
    localId: crypto.randomUUID(),
    file,
    previewUrl:
      canThumb && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : null,
    status: 'pending',
    progress: 0,
  };
}

/** Освобождает `ObjectURL` списка черновых файлов окна создания (защита от утечки памяти). */
export function revokePendingCreateFiles(files: readonly PendingCreateFile[]): void {
  if (typeof URL.revokeObjectURL !== 'function') return;
  for (const item of files) {
    if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
  }
}

/**
 * Компактная горизонтальная полоса квадратных миниатюр прикреплённых файлов (#495):
 * встраивается прямо внутрь нижней части поля «Описание» в окне создания (не раздувает
 * диалог по высоте — все плитки выстраиваются в один горизонтальный ряд с прокруткой).
 * Каждая плитка несёт «×» слева сверху и меню «⋯» справа сверху; при частичном сбое
 * загрузки после `POST /tasks` показывает панель повтора без создания дубля задачи.
 */
export function TaskCreateFilesStrip({
  files,
  inlineError,
  partialTaskCreated,
  partialUploadFailed = false,
  uploading,
  embedded = false,
  onAddFiles,
  onRemove,
  onRetryFailed,
  onOpenCreatedTask,
}: {
  files: readonly PendingCreateFile[];
  /** Инлайн-ошибка выбора файла (>200 МБ или >20 файлов). */
  inlineError: string | null;
  /** Задача уже создана; при активной загрузке — статус загрузки, при сбое — повтор или «Открыть задачу». */
  partialTaskCreated: boolean;
  /** Был реальный сбой загрузки файлов после создания задачи (после удаления упавших файлов держим «Задача создана» + «Открыть задачу», #1969). */
  partialUploadFailed?: boolean;
  uploading: boolean;
  /** true — рендерится внутри рамки редактора «Описание» снизу (тонкий верхний разделитель). */
  embedded?: boolean;
  /** Быстрое добавление ещё файлов кнопкой «+» в конце ряда. */
  onAddFiles?: (files: File[]) => void;
  onRemove: (localId: string) => void;
  onRetryFailed: () => void;
  onOpenCreatedTask: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  if (files.length === 0 && !inlineError && !partialTaskCreated) return null;
  const hasRetryable = files.some((item) => item.status === 'error' || item.status === 'pending');
  const canAddMore =
    Boolean(onAddFiles) && !uploading && files.length < TASK_ATTACHMENT_LIMITS.maxFiles;

  return (
    <div
      data-slot="task-create-files"
      className={cn('flex min-w-0 flex-col gap-2', embedded ? 'px-2.5 pt-1 pb-2.5' : '')}
    >
      {canAddMore ? (
        <input
          ref={inputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(event) => {
            const picked = Array.from(event.target.files ?? []);
            if (picked.length > 0) onAddFiles?.(picked);
            event.target.value = '';
          }}
        />
      ) : null}

      {files.length > 0 ? (
        <div className="flex min-w-0 flex-nowrap items-center gap-2 overflow-x-auto pb-0.5">
          {files.map((item) => (
            <TaskFileTile
              key={item.localId}
              size="sm"
              name={item.file.name}
              mime={item.file.type || 'application/octet-stream'}
              sizeBytes={item.file.size}
              thumbUrl={item.previewUrl}
              status={item.status}
              progress={item.progress}
              errorText={item.error}
              onRemove={
                !uploading && item.status !== 'done' ? () => onRemove(item.localId) : undefined
              }
            />
          ))}

          {canAddMore ? (
            <button
              type="button"
              aria-label={ui.tasks.files.addMore}
              title={ui.tasks.files.addMore}
              onClick={() => inputRef.current?.click()}
              className="flex size-[76px] shrink-0 flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-border text-muted-foreground transition-colors hover:border-primary/50 hover:bg-accent/50 hover:text-foreground"
            >
              <Plus className="size-4" strokeWidth={1.75} />
            </button>
          ) : null}
        </div>
      ) : null}

      {inlineError ? (
        <p className="text-xs text-danger" aria-live="polite">
          {inlineError}
        </p>
      ) : null}

      {partialTaskCreated && uploading ? (
        <div
          role="status"
          aria-live="polite"
          data-slot="task-create-files-uploading"
          className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
        >
          <Loader2 className="size-4 shrink-0 animate-spin text-primary" strokeWidth={1.75} />
          <span>{ui.tasks.files.createdUploading}</span>
        </div>
      ) : partialTaskCreated && hasRetryable ? (
        <div
          role="alert"
          data-slot="task-create-files-error"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger-soft/50 px-3 py-2 text-xs"
        >
          <span className="text-danger">{ui.tasks.files.partialCreateError}</span>
          <div className="flex items-center gap-1.5">
            <Button type="button" variant="ghost" size="sm" onClick={onRetryFailed}>
              <RotateCw className="size-4" strokeWidth={1.75} data-icon="inline-start" />
              {ui.tasks.files.retry}
            </Button>
            <Button type="button" variant="secondary" size="sm" onClick={onOpenCreatedTask}>
              {ui.tasks.files.openTask}
            </Button>
          </div>
        </div>
      ) : partialTaskCreated && partialUploadFailed ? (
        <div
          role="status"
          aria-live="polite"
          data-slot="task-create-files-created"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
        >
          <span>{ui.tasks.created}</span>
          <Button type="button" variant="secondary" size="sm" onClick={onOpenCreatedTask}>
            {ui.tasks.files.openTask}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
