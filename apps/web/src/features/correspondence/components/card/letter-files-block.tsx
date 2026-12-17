import { useRef } from 'react';
import { Download, Paperclip, Star, Trash2, Upload } from 'lucide-react';
import type { LetterDetail } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentContent,
  AttachmentDescription,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTitle,
  AttachmentTrigger,
} from '@nodus/ui/components/attachment';
import { Button } from '@nodus/ui/components/button';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import { FileTypeIcon } from '../../../../shared/files/file-type-icon.js';
import { formatBytes } from '../../../../shared/lib/format.js';
import { useSetMainDocument } from '../../api/letters-mutations.js';
import {
  useDeleteLetterAttachment,
  useUploadLetterAttachments,
} from '../../api/letters-outgoing-mutations.js';
import { mainDocumentCandidates, mainDocumentOf } from '../../lib/letter-main-document.js';

/** Файлы письма для показа: текст письма (`.txt`/`.html`) чипом НЕ
 *  показывается — материальная форма текста только PDF-копия («Основной
 *  документ письма», вердикт владельца 28.10: «текст письма только pdf
 *  всегда»), сам текст — вкладкой «Текст письма»; исходник (.eml, #56) —
 *  служебный, inline-картинки (#56, Р9) — внутри «Письма». */
export function visibleLetterFiles(letter: LetterDetail) {
  return letter.attachments.filter(
    (file) => file.role !== 'source' && file.role !== 'body' && !file.inline,
  );
}

/**
 * Блок «Файлы» карточки письма (#55; #464 — исходящие):
 * - показывает главный документ, PDF-копию текста, скан подписи (`signed_scan`)
 *   и приложения;
 * - в черновике исходящего (`access.canEditFiles`) позволяет загрузить/заменить
 *   основной документ, добавить приложения и удалить файл;
 * - после регистрации бумажной подписи (`access.canUploadSignedScan`) позволяет
 *   канцелярии загрузить/заменить скан подписанного письма.
 */
export function LetterFilesBlock({
  letter,
  activeId,
  onOpen,
}: {
  letter: LetterDetail;
  /** Вложение активной вкладки панели (подсветка плитки). */
  activeId: string | null;
  onOpen: (attachmentId: string) => void;
}) {
  const files = visibleLetterFiles(letter);
  const setMain = useSetMainDocument(letter.id);
  const upload = useUploadLetterAttachments(letter.id);
  const remove = useDeleteLetterAttachment(letter.id);
  const mainInputRef = useRef<HTMLInputElement>(null);
  const attInputRef = useRef<HTMLInputElement>(null);
  const scanInputRef = useRef<HTMLInputElement>(null);

  const main = mainDocumentOf(letter);
  const hasMain = letter.attachments.some((f) => f.role === 'main');
  const hasScan = letter.attachments.some((f) => f.role === 'signed_scan');
  const candidates = mainDocumentCandidates(letter);
  const canEditFiles = Boolean(letter.access.canEditFiles);
  const canUploadScan = Boolean(letter.access.canUploadSignedScan);
  const canStar =
    letter.direction === 'incoming' &&
    candidates.length > 1 &&
    letter.access.canEdit &&
    letter.registeredAt === null;

  if (files.length === 0 && !canEditFiles && !canUploadScan) return null;
  const out = ui.letters.outgoing;

  return (
    <section className="mt-7">
      <NodeLabel label={ui.letters.card.files} count={files.length} />

      {canEditFiles || canUploadScan ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {canEditFiles ? (
            <>
              <input
                ref={mainInputRef}
                type="file"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) upload.mutate({ role: 'main', files: [file] });
                  e.target.value = '';
                }}
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={upload.isPending}
                onClick={() => mainInputRef.current?.click()}
              >
                <Upload className="size-3.5" data-icon="inline-start" />
                {hasMain ? out.replaceDocument : out.uploadDocument}
              </Button>
              <input
                ref={attInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  const list = Array.from(e.target.files ?? []);
                  if (list.length > 0) upload.mutate({ role: 'attachment', files: list });
                  e.target.value = '';
                }}
              />
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={upload.isPending}
                onClick={() => attInputRef.current?.click()}
              >
                <Paperclip className="size-3.5" data-icon="inline-start" />
                {out.addAttachment}
              </Button>
            </>
          ) : null}
          {canUploadScan ? (
            <>
              <input
                ref={scanInputRef}
                type="file"
                accept=".pdf,image/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) upload.mutate({ role: 'signed_scan', files: [file] });
                  e.target.value = '';
                }}
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={upload.isPending}
                onClick={() => scanInputRef.current?.click()}
              >
                <Upload className="size-3.5" data-icon="inline-start" />
                {hasScan ? out.replaceSignedScan : out.uploadSignedScan}
              </Button>
            </>
          ) : null}
        </div>
      ) : null}

      {files.length > 0 ? (
        <AttachmentGroup className="mt-2 flex-wrap overflow-visible">
          {files.map((file) => {
            const isMain = main?.id === file.id;
            const canRemove =
              (file.role === 'signed_scan' && canUploadScan) ||
              ((file.role === 'main' || file.role === 'attachment') && canEditFiles);
            return (
              <Attachment
                key={file.id}
                size="sm"
                className={cn('w-full sm:w-64', activeId === file.id && 'border-port/60')}
              >
                <AttachmentMedia>
                  <FileTypeIcon mime={file.mime} name={file.name} />
                </AttachmentMedia>
                <AttachmentContent>
                  <AttachmentTitle title={file.name}>{file.name}</AttachmentTitle>
                  <AttachmentDescription>
                    <span className="font-mono tabular-nums">{formatBytes(file.size)}</span>
                    {file.role === 'signed_scan' ? (
                      <span className="ml-1.5 text-primary">{out.signedScanRole}</span>
                    ) : null}
                  </AttachmentDescription>
                </AttachmentContent>
                <AttachmentTrigger
                  aria-label={`${ui.letters.card.openFile}: ${file.name}`}
                  title={ui.letters.card.openFile}
                  onClick={() => onOpen(file.id)}
                />
                <AttachmentActions>
                  {canStar ? (
                    <AttachmentAction asChild>
                      <button
                        type="button"
                        aria-pressed={isMain}
                        aria-label={
                          isMain
                            ? ui.letters.card.mainDocument.starActive
                            : `${ui.letters.card.mainDocument.star}: ${file.name}`
                        }
                        title={
                          isMain
                            ? ui.letters.card.mainDocument.starActive
                            : ui.letters.card.mainDocument.star
                        }
                        disabled={setMain.isPending}
                        onClick={() => {
                          if (!isMain) setMain.mutate(file.id);
                        }}
                      >
                        <Star
                          className={cn(
                            'size-4 transition-colors',
                            isMain ? 'fill-warning text-warning' : 'text-muted-foreground',
                          )}
                          strokeWidth={1.75}
                        />
                      </button>
                    </AttachmentAction>
                  ) : null}
                  <AttachmentAction asChild>
                    <a
                      href={file.url}
                      download={file.name}
                      aria-label={`${ui.letters.body.download}: ${file.name}`}
                      title={ui.letters.body.download}
                    >
                      <Download />
                    </a>
                  </AttachmentAction>
                  {canRemove ? (
                    <AttachmentAction asChild>
                      <button
                        type="button"
                        disabled={remove.isPending}
                        aria-label={`${out.removeAttachment}: ${file.name}`}
                        title={out.removeAttachment}
                        onClick={() => remove.mutate(file.id)}
                      >
                        <Trash2 />
                      </button>
                    </AttachmentAction>
                  ) : null}
                </AttachmentActions>
              </Attachment>
            );
          })}
        </AttachmentGroup>
      ) : null}
    </section>
  );
}
