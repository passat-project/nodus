import { FileText } from 'lucide-react';
import {
  attachmentPreviewKind,
  TASK_ATTACHMENT_LIMITS,
  ui,
  type SystemFileRef,
} from '@nodus/contracts';

import { useViewerHost } from '../files/viewer-host.js';
import { formatBytes } from '../lib/format.js';
import { LinkifiedEntityText } from './message-text.js';

/**
 * Компактное тело системной карточки `task_result_set` в чате задачи (#1848):
 * превью текста (до 3 строк) + ряд кликабельных миниатюр/плиток файлов с размером.
 */
export function SystemResultPreview({
  excerpt,
  files,
}: {
  excerpt: string;
  files: readonly SystemFileRef[];
}) {
  const viewer = useViewerHost();
  if (!excerpt && files.length === 0) return null;

  return (
    <div className="flex flex-col gap-1.5">
      {excerpt ? (
        <p className="line-clamp-3 text-xs leading-snug wrap-anywhere text-foreground/90">
          <LinkifiedEntityText text={excerpt} />
        </p>
      ) : null}
      {files.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {files.map((file, index) => {
            const mime = file.mime ?? 'application/octet-stream';
            const kind = attachmentPreviewKind(file.name, mime);
            const size = file.size ?? 0;
            const isThumb =
              kind === 'image' &&
              Boolean(file.url) &&
              size <= TASK_ATTACHMENT_LIMITS.imageThumbMaxBytes;

            return file.url ? (
              <button
                key={`${file.fileId}:${index}`}
                type="button"
                onClick={() =>
                  viewer.open({
                    fileId: file.fileId,
                    name: file.name,
                    mime,
                    size,
                    url: file.url!,
                    pdfUrl: file.pdfUrl ?? null,
                    previewKind: kind,
                  })
                }
                title={file.name}
                className="flex max-w-48 min-w-0 cursor-pointer items-center gap-1.5 rounded-md border border-border bg-card/80 p-1 pr-2 text-left transition-colors hover:border-primary/45 hover:bg-accent/50"
              >
                {isThumb ? (
                  <img
                    src={file.url}
                    alt={file.name}
                    loading="lazy"
                    decoding="async"
                    className="size-8 shrink-0 rounded object-cover"
                  />
                ) : (
                  <span className="flex size-8 shrink-0 items-center justify-center rounded bg-muted">
                    <FileText className="size-4 text-muted-foreground" strokeWidth={1.75} />
                  </span>
                )}
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-[11px] font-medium text-foreground">
                    {file.name}
                  </span>
                  {size > 0 ? (
                    <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                      {formatBytes(size)}
                    </span>
                  ) : null}
                </span>
              </button>
            ) : (
              <span
                key={`${file.fileId}:${index}`}
                title={ui.tasks.files.fileRemovedTooltip}
                className="inline-flex items-center gap-1 rounded-md border border-border/60 bg-muted/30 px-2 py-1 text-[11px] text-muted-foreground/70 line-through"
              >
                {file.name}
              </span>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
