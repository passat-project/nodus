import { Mic } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import type { VoiceHoldBinding } from './use-voice-hold.js';

/**
 * Кнопка микрофона композера (#1172/#1301): на телефоне — удержание с
 * жестами, на ПК и в Tauri — привычный клик. `touch-action: none` и
 * `select-none`/`-webkit-touch-callout` гасят скролл, выделение и контекстное
 * меню длинного нажатия, пока палец ведёт жест.
 */
export function VoiceMicButton({
  align,
  disabled = false,
  hold,
  onStart,
  iconClassName,
}: {
  align: string;
  disabled?: boolean;
  hold?: VoiceHoldBinding;
  onStart: () => void;
  /** Анимация появления иконки при смене слота отправка ↔ микрофон (#1525). */
  iconClassName?: string;
}) {
  const holdEnabled = hold?.enabled === true;
  const holding = holdEnabled && hold.state.phase === 'holding';
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      disabled={disabled}
      className={cn(
        'shrink-0 text-muted-foreground',
        holding ? 'text-destructive' : 'hover:text-info',
        holdEnabled && 'touch-none select-none [-webkit-touch-callout:none]',
        align,
      )}
      aria-label={ui.chat.voiceRecordStart}
      title={ui.chat.voiceRecordStart}
      data-voice-hold={holding ? 'active' : undefined}
      onClick={holdEnabled ? hold.handlers.onClick : onStart}
      onPointerDown={holdEnabled ? hold.handlers.onPointerDown : undefined}
      onContextMenu={holdEnabled ? hold.handlers.onContextMenu : undefined}
    >
      <span className={cn('inline-flex', iconClassName)}>
        <Mic strokeWidth={1.75} />
      </span>
    </Button>
  );
}
