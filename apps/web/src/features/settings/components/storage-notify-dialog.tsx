import { useState } from 'react';
import { Lock, ShieldAlert } from 'lucide-react';
import { ui, type StorageFileRow } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@nodus/ui/components/dialog';
import { Textarea } from '@nodus/ui/components/textarea';

import { formatDateTimeShort, formatStorageBytes, plural } from '../../../shared/lib/format.js';

const strings = ui.portalSettings.storage;

/**
 * Компактное окно отправки мягкого уведомления сотруднику о большом объёме вложений (#1238).
 * Канон кнопок: футер `size="default"`, «Отмена» `variant="ghost"`, primary — действие.
 */
export function StorageNotifyUserDialog({
  target,
  pending,
  onClose,
  onSend,
}: {
  target: { userId: string; displayName: string } | null;
  pending: boolean;
  onClose: () => void;
  onSend: (userId: string, note?: string) => void;
}) {
  const [note, setNote] = useState('');
  if (!target) return null;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md" onInteractOutside={(e) => e.preventDefault()}>
        <DialogTitle>{strings.dialogs.notifyTitle}</DialogTitle>
        <DialogDescription className="text-sm text-muted-foreground">
          {target.displayName} — {strings.dialogs.notifyDesc}
        </DialogDescription>
        <div className="space-y-1.5">
          <label
            className="text-xs font-medium text-muted-foreground"
            htmlFor="storage-notify-note"
          >
            {strings.dialogs.notifyNoteLabel}
          </label>
          <Textarea
            id="storage-notify-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={300}
            rows={3}
            placeholder={strings.dialogs.notifyNotePlaceholder}
          />
        </div>
        <div className="flex items-center justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={onClose} disabled={pending}>
            {ui.common.cancel}
          </Button>
          <Button
            onClick={() => {
              onSend(target.userId, note.trim() || undefined);
              setNote('');
            }}
            disabled={pending}
          >
            {strings.dialogs.notifySend}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Окно метаданных файла (#1238, приватность В1): показывает только имя,
 * расширение, тип, объём (оригинал + версии + превью), источник, владельца и
 * дату — без скачивания и без предпросмотра содержимого.
 */
export function StorageFileDetailsDialog({
  file,
  onClose,
  onMoveToTrash,
}: {
  file: StorageFileRow | null;
  onClose: () => void;
  onMoveToTrash: (file: StorageFileRow) => void;
}) {
  if (!file) return null;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg" aria-describedby={undefined}>
        <DialogTitle className="pr-8 break-all">{file.name}</DialogTitle>
        <div className="space-y-2.5 text-sm">
          <div className="grid grid-cols-[10rem_1fr] gap-y-2 border-y border-border/60 py-3">
            <span className="text-muted-foreground">{strings.columns.owner}</span>
            <span className="text-foreground">
              {file.owner.displayName}
              {file.owner.departmentName ? (
                <span className="ml-1.5 text-muted-foreground">({file.owner.departmentName})</span>
              ) : null}
            </span>
            <span className="text-muted-foreground">{strings.columns.source}</span>
            <span className="text-foreground">
              {strings.sources[file.source]}
              {file.contextLabel ? ` · ${file.contextLabel}` : ''}
            </span>
            <span className="text-muted-foreground">{strings.columns.category}</span>
            <span className="text-foreground">
              {strings.categories[file.category]}
              {file.extension ? ` (.${file.extension})` : ''}
            </span>
            <span className="text-muted-foreground">{strings.columns.size}</span>
            <span className="font-mono text-foreground tabular-nums">
              {formatStorageBytes(file.totalBytes)}
              {file.versionsBytes > 0 || file.derivativesBytes > 0 ? (
                <span className="ml-1.5 text-xs text-muted-foreground">
                  ({formatStorageBytes(file.size)} + {strings.kpi.siloVersions}{' '}
                  {formatStorageBytes(file.versionsBytes)} + {strings.kpi.siloDerivatives}{' '}
                  {formatStorageBytes(file.derivativesBytes)})
                </span>
              ) : null}
            </span>
            <span className="text-muted-foreground">{strings.columns.versions}</span>
            <span className="font-mono text-foreground tabular-nums">{file.versionCount}</span>
            {file.sharedCopiesCount > 1 ? (
              <>
                <span className="text-muted-foreground">{strings.dialogs.detailsStorageLabel}</span>
                <span className="font-mono text-foreground tabular-nums">
                  {strings.dialogs.detailsSharedValue} ({file.sharedCopiesCount}{' '}
                  {plural(file.sharedCopiesCount, strings.kpi.filesWord)})
                </span>
              </>
            ) : null}
            <span className="text-muted-foreground">{strings.columns.createdAt}</span>
            <span className="font-mono text-foreground tabular-nums">
              {formatDateTimeShort(file.createdAt)}
            </span>
          </div>

          <div className="flex items-start gap-2 rounded-lg bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            {file.locked ? (
              <>
                <Lock className="mt-0.5 size-4 shrink-0 text-warning" strokeWidth={1.75} />
                <span>{strings.badges.officialLockedHint}</span>
              </>
            ) : (
              <>
                <ShieldAlert className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} />
                <span>{strings.dialogs.detailsPrivacyNote}</span>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={onClose}>
            {ui.common.close}
          </Button>
          {!file.locked ? (
            <Button
              variant="destructive"
              onClick={() => {
                onMoveToTrash(file);
                onClose();
              }}
            >
              {strings.actions.moveToTrash}
            </Button>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
