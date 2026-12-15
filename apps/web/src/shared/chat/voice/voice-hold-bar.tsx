import { ArrowUp, ChevronLeft, Lock, Mic } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { formatVoiceDuration } from './voice-format.js';
import {
  VOICE_HOLD_CANCEL_PX,
  VOICE_HOLD_LOCK_PX,
  type VoiceHoldState,
} from './voice-hold-gesture.js';

const CANCEL_SLIDE_MAX_PX = 40;

/**
 * Строка удержания микрофона на телефоне (#1301, модель Telegram): композер
 * остаётся ОДНОЙ строкой. Слева — пульс и таймер, по центру — слайдер отмены,
 * следующий за сдвигом пальца влево, справа (под пальцем) — крупная круглая
 * кнопка микрофона, над ней в воздухе — чип замка, подтягивающийся при свайпе
 * вверх. Сами жесты слушает `useVoiceHold` на `window`.
 */
export function VoiceHoldBar({ durationMs, hold }: { durationMs: number; hold: VoiceHoldState }) {
  const cancelProgress = Math.min(1, Math.max(0, hold.leftPx) / VOICE_HOLD_CANCEL_PX);
  const lockProgress = Math.min(1, Math.max(0, hold.upPx) / VOICE_HOLD_LOCK_PX);
  const cancelShift = Math.round(cancelProgress * CANCEL_SLIDE_MAX_PX);

  return (
    <span
      role="group"
      aria-label={ui.chat.voice}
      className="flex h-11 w-full touch-none items-center gap-1.5 px-1 select-none [-webkit-touch-callout:none] md:h-8"
    >
      <span className="flex shrink-0 items-center gap-1.5 pl-0.5">
        <span aria-hidden className="size-2 shrink-0 animate-pulse rounded-full bg-destructive" />
        <span className="min-w-[2.6rem] font-mono text-[11px] font-medium text-foreground tabular-nums">
          {formatVoiceDuration(durationMs)}
        </span>
      </span>

      <span className="relative flex min-w-0 flex-1 items-center justify-center overflow-hidden">
        {hold.cancelArmed ? (
          <span
            role="status"
            aria-live="polite"
            className="inline-flex items-center gap-1 text-xs font-medium whitespace-nowrap text-destructive"
          >
            <ChevronLeft className="size-4 shrink-0" strokeWidth={2.25} aria-hidden />
            {ui.chat.voiceHoldReleaseCancel}
          </span>
        ) : (
          <span
            className="inline-flex items-center gap-1 text-xs font-medium whitespace-nowrap text-muted-foreground"
            style={{ transform: `translateX(-${cancelShift}px)` }}
          >
            <ChevronLeft className="size-4 shrink-0" strokeWidth={2.25} aria-hidden />
            {ui.chat.voiceHoldCancelSlide}
          </span>
        )}
      </span>

      <span className="relative flex h-8 w-10 shrink-0 items-center justify-center">
        <span className="pointer-events-none absolute bottom-[calc(100%+1.25rem)] left-1/2 z-20 -translate-x-1/2">
          <span
            className={cn(
              'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium whitespace-nowrap',
              lockProgress > 0
                ? 'border-info/60 bg-popover text-info'
                : 'border-border/70 bg-popover text-muted-foreground',
            )}
            style={{
              transform: `translateY(${Math.round(lockProgress * 6)}px) scale(${0.96 + lockProgress * 0.06})`,
              opacity: 0.85 + lockProgress * 0.15,
            }}
          >
            <ArrowUp className="size-3.5 shrink-0" strokeWidth={2} aria-hidden />
            <Lock className="size-3 shrink-0" strokeWidth={2} aria-hidden />
            {ui.chat.voiceHoldLock}
          </span>
        </span>
        <span
          aria-hidden
          className={cn(
            'absolute top-1/2 left-1/2 flex size-14 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full',
            'bg-destructive text-destructive-foreground ring-4 ring-destructive/15',
            hold.cancelArmed && 'opacity-70',
          )}
        >
          <Mic className="size-6" strokeWidth={1.75} />
        </span>
      </span>
    </span>
  );
}
