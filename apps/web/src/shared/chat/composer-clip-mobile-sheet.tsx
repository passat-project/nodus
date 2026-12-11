import { Camera, ChartColumn, FileText, Image, Link2 } from 'lucide-react';
import { ui } from '@nodus/contracts';

import { AdaptiveSheet } from '../ui/adaptive-sheet.js';

/**
 * Мобильная шторка выбора вложений, опроса и ссылки на сущность для скрепки композера (#1283, #1395).
 * Вынесена из `composer-clip-menu.tsx` по правилу I5 (≤ 300 строк).
 */
export function ComposerClipMobileSheet({
  open,
  onOpenChange,
  attachmentsEnabled,
  pollEnabled,
  linkEnabled,
  onPickCamera,
  onPickPhoto,
  onPickFile,
  onOpenPoll,
  onOpenLink,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  attachmentsEnabled: boolean;
  pollEnabled: boolean;
  linkEnabled: boolean;
  onPickCamera: () => void;
  onPickPhoto: () => void;
  onPickFile: () => void;
  onOpenPoll: () => void;
  onOpenLink: () => void;
}) {
  return (
    <AdaptiveSheet open={open} onOpenChange={onOpenChange} title={ui.chat.attachFile}>
      <div className="flex flex-col gap-1 px-3 py-3">
        {attachmentsEnabled ? (
          <>
            <button
              type="button"
              onClick={onPickCamera}
              className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium text-foreground active:bg-accent"
            >
              <Camera className="size-5 shrink-0 text-primary" strokeWidth={1.75} />
              <span>{ui.mobile.chat.takePhoto}</span>
            </button>
            <button
              type="button"
              onClick={onPickPhoto}
              className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium text-foreground active:bg-accent"
            >
              <Image className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
              <span>{ui.mobile.chat.photoOrVideo}</span>
            </button>
            <button
              type="button"
              onClick={onPickFile}
              className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium text-foreground active:bg-accent"
            >
              <FileText className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
              <span>{ui.mobile.chat.attachFile}</span>
            </button>
            {pollEnabled ? (
              <button
                type="button"
                onClick={onOpenPoll}
                className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium text-foreground active:bg-accent"
              >
                <ChartColumn className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                <span>{ui.mobile.chat.createPoll}</span>
              </button>
            ) : null}
          </>
        ) : null}
        {linkEnabled ? (
          <button
            type="button"
            onClick={onOpenLink}
            className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium text-foreground active:bg-accent"
          >
            <Link2 className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
            <span>{ui.chat.entityMentions.clipMenuLink}</span>
          </button>
        ) : null}
      </div>
    </AdaptiveSheet>
  );
}
