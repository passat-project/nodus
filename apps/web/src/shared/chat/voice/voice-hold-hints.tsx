import { ArrowLeft, ArrowUp } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

/**
 * Подсказки жеста удержания микрофона (#1301): «влево — отмена»,
 * «вверх — замок» и что произойдёт при отпускании. Живут одной строкой над
 * панелью записи; при достижении порога подсвечиваются токеном действия.
 */
export function VoiceHoldHints({
  cancelArmed,
  lockArmed,
}: {
  cancelArmed: boolean;
  lockArmed: boolean;
}) {
  return (
    <span
      role="group"
      aria-label={ui.chat.voice}
      className="flex w-full items-center justify-between gap-1.5 px-1 text-xs font-medium"
    >
      <span
        className={cn(
          'inline-flex shrink-0 items-center gap-1 rounded-full border border-transparent px-1 py-0.5 whitespace-nowrap transition-colors',
          cancelArmed
            ? 'border-destructive/40 bg-destructive/10 text-destructive'
            : 'text-muted-foreground',
        )}
      >
        <ArrowLeft className="size-[0.8rem]" strokeWidth={2} aria-hidden />
        {ui.chat.voiceHoldCancel}
      </span>

      <span
        aria-live="polite"
        className={cn(
          'min-w-0 text-center leading-tight transition-colors',
          cancelArmed ? 'text-destructive' : lockArmed ? 'text-info' : 'text-foreground',
        )}
      >
        {cancelArmed
          ? ui.chat.voiceHoldReleaseCancel
          : lockArmed
            ? ui.chat.voiceHoldReleaseLock
            : ui.chat.voiceHoldReleaseSend}
      </span>

      <span
        className={cn(
          'inline-flex shrink-0 items-center gap-1 rounded-full border border-transparent px-1 py-0.5 whitespace-nowrap transition-colors',
          lockArmed ? 'border-info/40 bg-info/10 text-info' : 'text-muted-foreground',
        )}
      >
        <ArrowUp className="size-[0.8rem]" strokeWidth={2} aria-hidden />
        {ui.chat.voiceHoldLock}
      </span>
    </span>
  );
}
