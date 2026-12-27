import { FileText, X } from 'lucide-react';
import type { MessageAttachment, TaskResultFile } from '@nodus/contracts';
import { TASK_ATTACHMENT_LIMITS, ui } from '@nodus/contracts';

import { toViewerTarget } from '../../../chat/vault-list.js';
import { useViewerStore } from '../../../files/viewer-store.js';

/**
 * Выбранный файл итога из чата: имя открывает просмотр, крестик снимает выбор.
 * Крестик намеренно без подсветки при наведении и нажатии (#965).
 */
export function AttachmentChip({
  attachment,
  onRemove,
}: {
  attachment: MessageAttachment;
  onRemove: () => void;
}) {
  return (
    <span className="flex max-w-44 min-w-0 items-center rounded-md border border-border text-xs">
      <button
        type="button"
        onClick={() => useViewerStore.getState().open(toViewerTarget(attachment))}
        className="flex min-w-0 flex-1 items-center gap-1.5 py-1 pl-1.5 text-left transition-colors hover:bg-accent/40"
        title={attachment.name}
      >
        {attachment.kind === 'image' && (attachment.thumbnailUrl ?? attachment.url) ? (
          <img
            src={attachment.thumbnailUrl ?? attachment.url ?? ''}
            alt={attachment.name}
            className="size-6 shrink-0 rounded object-cover"
            loading="lazy"
          />
        ) : (
          <FileText className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
        )}
        <span className="min-w-0 truncate">{attachment.name}</span>
      </button>
      <button
        type="button"
        aria-label={`${ui.common.remove}: ${attachment.name}`}
        title={ui.common.remove}
        onClick={onRemove}
        className="shrink-0 cursor-pointer p-1 text-muted-foreground focus:outline-none"
      >
        <X className="size-4" strokeWidth={1.75} />
      </button>
    </span>
  );
}

/** Прямой файл результата задачи (`task_results.file_ids`, #1848, #1916): клик открывает просмотр, крестик убирает из ревизии. */
export function DirectFileChip({
  file,
  disabled,
  onRemove,
}: {
  file: TaskResultFile;
  disabled: boolean;
  onRemove: () => void;
}) {
  const isImageThumb =
    file.previewKind === 'image' && file.size <= TASK_ATTACHMENT_LIMITS.imageThumbMaxBytes;
  const openViewer = () =>
    useViewerStore.getState().open({
      fileId: file.fileId,
      name: file.name,
      mime: file.mime,
      size: file.size,
      url: file.url,
      pdfUrl: file.pdfUrl,
      previewKind: file.previewKind,
    });
  return (
    <span className="flex max-w-44 min-w-0 items-center rounded-md border border-border text-xs">
      <button
        type="button"
        onClick={openViewer}
        className="flex min-w-0 flex-1 items-center gap-1.5 py-1 pl-1.5 text-left transition-colors hover:bg-accent/40"
        title={file.name}
      >
        {isImageThumb && file.url ? (
          <img
            src={file.url}
            alt={file.name}
            className="size-6 shrink-0 rounded object-cover"
            loading="lazy"
          />
        ) : (
          <FileText className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
        )}
        <span className="min-w-0 truncate">{file.name}</span>
      </button>
      {!disabled ? (
        <button
          type="button"
          aria-label={`${ui.common.remove}: ${file.name}`}
          title={ui.common.remove}
          onClick={onRemove}
          className="shrink-0 cursor-pointer p-1 text-muted-foreground focus:outline-none"
        >
          <X className="size-4" strokeWidth={1.75} />
        </button>
      ) : null}
    </span>
  );
}
