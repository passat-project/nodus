import { useState } from 'react';
import { Eye, FileX2, Pencil } from 'lucide-react';
import type { ReactNode } from 'react';
import type { LetterAttachment, LetterDetail } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { FileViewerBody } from '../../../shared/files/file-viewer-body.js';
import type { ViewerTarget } from '../../../shared/files/viewer-store.js';

/** Цель общего просмотрщика по вложению письма. */
export function viewerTargetOf(attachment: LetterAttachment): ViewerTarget {
  return {
    fileId: attachment.fileId,
    name: attachment.name,
    mime: attachment.mime,
    size: attachment.size,
    url: attachment.url,
    pdfUrl: attachment.pdfUrl,
  };
}

/**
 * Вкладка «Письмо» (#55, Р8; #56; #464 — исходящие):
 * - в черновике исходящего (`access.canEditFiles`) для офисного файла
 *   предоставляет переключение в режим редактирования ONLYOFFICE (`mode="edit"`);
 * - после выхода из черновика файлы заморожены (`mode="view"`).
 */
export function LetterBodyView({
  letter,
  attachmentId,
  empty,
}: {
  letter: LetterDetail;
  attachmentId?: string;
  /** Пустое тело: карточка — своё. */
  empty?: ReactNode;
}) {
  const byId = (id: string) => letter.attachments.find((a) => a.id === id);
  const canEditDraft = Boolean(letter.access.canEditFiles);

  if (attachmentId) {
    const attachment = byId(attachmentId);
    return attachment ? (
      <AttachmentView key={attachment.id} attachment={attachment} canEdit={canEditDraft} />
    ) : null;
  }
  if (letter.body.kind === 'none') {
    return <>{empty ?? <BodyEmpty title={ui.letters.body.none} />}</>;
  }
  const main = byId(letter.body.attachmentId);
  if (!main) return <>{empty ?? <BodyEmpty title={ui.letters.body.none} />}</>;
  return <AttachmentView key={main.id} attachment={main} canEdit={canEditDraft} />;
}

function AttachmentView({
  attachment,
  canEdit,
}: {
  attachment: LetterAttachment;
  canEdit: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [engineFailed, setEngineFailed] = useState(false);
  const allowOfficeEdit = canEdit && attachment.previewKind === 'office' && !engineFailed;
  const effectiveMode = allowOfficeEdit && editing ? 'edit' : 'view';

  return (
    <div className="flex size-full min-h-0 flex-col">
      {allowOfficeEdit ? (
        <div className="flex h-9 shrink-0 items-center justify-end gap-2 border-b border-border px-3">
          <Button
            type="button"
            size="sm"
            variant={effectiveMode === 'edit' ? 'secondary' : 'outline'}
            onClick={() => setEditing((prev) => !prev)}
            className="h-7 text-xs"
          >
            {effectiveMode === 'edit' ? (
              <>
                <Eye className="size-3.5" data-icon="inline-start" />
                {ui.common.close}
              </>
            ) : (
              <>
                <Pencil className="size-3.5" data-icon="inline-start" />
                {ui.letters.outgoing.editInOffice}
              </>
            )}
          </Button>
        </div>
      ) : null}
      <div className="min-h-0 flex-1">
        <FileViewerBody
          key={`${attachment.fileId}:${effectiveMode}`}
          target={viewerTargetOf(attachment)}
          mode={effectiveMode}
          fit="width"
          onEngineError={() => setEngineFailed(true)}
        />
      </div>
    </div>
  );
}

export function BodyEmpty({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="grid size-full place-items-center p-6">
      <div className="flex max-w-sm flex-col items-center gap-2 text-center">
        <span className="grid size-11 place-items-center rounded-[10px] bg-muted text-muted-foreground">
          <FileX2 className="size-5" strokeWidth={1.5} aria-hidden />
        </span>
        <p className="text-sm font-medium text-foreground">{title}</p>
        {hint ? <p className="text-xs leading-relaxed text-muted-foreground">{hint}</p> : null}
      </div>
    </div>
  );
}
