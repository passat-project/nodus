import { useEffect } from 'react';
import { Loader2, Play, Sparkles, Trash2 } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { PauseGlyph } from '../../ui/pause-glyph.js';
import { SendHexIcon } from '../../ui/send-hex-icon.js';
import type { ComposerVoiceAction } from '../use-composer-voice.js';
import { useVoiceDraftPreview } from './use-voice-draft-preview.js';
import { formatVoiceDuration } from './voice-format.js';
import type { VoiceRecordingDraft } from './voice-recorder-engine.js';
import { VoiceWaveform } from './voice-waveform.js';

/**
 * Однострочная панель голосового в композере (#1172/#1301, модель Telegram):
 * 1) `VoiceLiveBar` — живая запись: корзина слева, по центру полоса с пульсом,
 *    таймером и волной, справа — пауза (в строке на ПК и парящая над
 *    отправкой на телефоне) и отправка;
 * 2) `VoiceDraftBar` — черновик на паузе/отправке: корзина слева, в полосе
 *    Play/Pause у левого края волны, время и отправка справа. Заменяет строку
 *    ввода той же высоты (`h-11 md:h-8`) без второго этажа над полем.
 */

function VoiceSendButton({
  uploading,
  disabled = false,
  action = 'send',
  onSend,
}: {
  uploading: boolean;
  disabled?: boolean;
  /** Действие записи: отправить голосовое или распознать в текст (#1300). */
  action?: ComposerVoiceAction;
  onSend: () => void;
}) {
  const transcribe = action === 'transcribe';
  const label = uploading
    ? transcribe
      ? ui.chat.voiceRecognizing
      : ui.chat.voiceRecordSend
    : transcribe
      ? ui.chat.voiceTranscribe
      : ui.chat.voiceRecordSend;
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      onClick={onSend}
      disabled={disabled || uploading}
      aria-busy={uploading || undefined}
      aria-label={label}
      title={label}
      className="shrink-0 text-info hover:text-info"
    >
      {uploading ? (
        <Loader2 className="size-4 animate-spin" strokeWidth={2} />
      ) : transcribe ? (
        <Sparkles className="size-4" strokeWidth={2} />
      ) : (
        <SendHexIcon className="size-5" />
      )}
    </Button>
  );
}

function VoiceDeleteButton({
  disabled = false,
  onDiscard,
}: {
  disabled?: boolean;
  onDiscard: () => void;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      onClick={onDiscard}
      disabled={disabled}
      aria-label={ui.chat.voiceRecordDelete}
      title={ui.chat.voiceRecordDelete}
      className="shrink-0 text-muted-foreground hover:text-destructive"
    >
      <Trash2 className="size-4" strokeWidth={1.75} />
    </Button>
  );
}

/** Живая запись: пульс, таймер, живая волна из `AnalyserNode`; пауза — в строке на ПК, над отправкой на телефоне. */
export function VoiceLiveBar({
  durationMs,
  liveLevels,
  uploading = false,
  pauseEnabled = true,
  sendEnabled = true,
  voiceAction = 'send',
  onPause,
  onDiscard,
  onSend,
}: {
  durationMs: number;
  liveLevels: readonly number[];
  uploading?: boolean;
  pauseEnabled?: boolean;
  sendEnabled?: boolean;
  /** Действие записи: отправить голосовое или распознать в текст (#1300). */
  voiceAction?: ComposerVoiceAction;
  onPause: () => void;
  onDiscard: () => void;
  onSend: () => void;
}) {
  const bars = liveLevels.length > 0 ? liveLevels : [12, 16, 12];
  return (
    <span
      role="group"
      aria-label={ui.chat.voice}
      className="relative flex h-11 w-full items-center gap-1.5 px-1 md:h-8"
    >
      <VoiceDeleteButton disabled={uploading} onDiscard={onDiscard} />
      <span className="relative flex h-full min-w-0 flex-1 items-center overflow-hidden rounded-full bg-muted/50 px-3">
        <span className="flex shrink-0 items-center gap-1.5">
          <span aria-hidden className="size-2 shrink-0 animate-pulse rounded-full bg-destructive" />
          <span className="min-w-[2.8rem] font-mono text-[11px] font-medium text-foreground tabular-nums">
            {formatVoiceDuration(durationMs)}
          </span>
        </span>
        {/* Живая скользящая волна громкости микрофона (плотные штрихи без
            transition-[height], чтобы при сдвиге окна палочки не дребезжали). */}
        <span
          aria-hidden
          className="ml-2 flex h-6 min-w-0 flex-1 items-center gap-[1.5px] overflow-hidden"
        >
          {bars.map((level, index) => (
            <span
              key={index}
              className="w-[2px] shrink-0 rounded-full bg-info/80"
              style={{ height: `${Math.max(14, Math.min(100, level))}%` }}
            />
          ))}
        </span>
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        onClick={onPause}
        disabled={uploading || !pauseEnabled}
        aria-label={ui.chat.voiceRecordPause}
        title={ui.chat.voiceRecordPause}
        className="absolute right-1 bottom-[calc(100%+0.6rem)] z-20 size-8 rounded-full border border-border bg-card text-foreground hover:bg-muted md:static md:size-8 md:shrink-0 md:rounded-lg md:border-transparent md:bg-transparent md:text-muted-foreground md:hover:border-border md:hover:bg-muted/60 md:hover:text-foreground"
      >
        <PauseGlyph className="size-4" />
      </Button>
      <VoiceSendButton
        uploading={uploading}
        disabled={!sendEnabled}
        action={voiceAction}
        onSend={onSend}
      />
    </span>
  );
}

/** Черновик на паузе: корзина, Play/Pause у левого края волны, время и отправка. */
export function VoiceDraftBar({
  draft,
  uploading = false,
  voiceAction = 'send',
  onDiscard,
  onSend,
}: {
  draft: VoiceRecordingDraft;
  uploading?: boolean;
  /** Действие с черновиком: отправить вложение или распознать (#1300). */
  voiceAction?: ComposerVoiceAction;
  onDiscard: () => void;
  onSend: () => void;
}) {
  const preview = useVoiceDraftPreview(draft);
  const { pause } = preview;

  useEffect(() => {
    if (uploading) pause();
  }, [pause, uploading]);

  const progress = draft.durationMs > 0 ? Math.min(1, preview.currentMs / draft.durationMs) : 0;
  const timeLabel =
    preview.playing || preview.currentMs > 0
      ? `${formatVoiceDuration(preview.currentMs)} / ${formatVoiceDuration(draft.durationMs)}`
      : formatVoiceDuration(draft.durationMs);

  function togglePreview(): void {
    if (uploading) return;
    preview.toggle();
  }

  return (
    <span
      role="group"
      aria-label={ui.chat.voice}
      className="flex h-11 w-full items-center gap-1.5 px-1 md:h-8"
    >
      <VoiceDeleteButton
        disabled={uploading}
        onDiscard={() => {
          preview.pause();
          onDiscard();
        }}
      />
      <span className="relative flex h-full min-w-0 flex-1 items-center gap-2 overflow-hidden rounded-full bg-muted/50 px-2">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={togglePreview}
          disabled={uploading}
          aria-label={preview.playing ? ui.chat.voicePreviewPause : ui.chat.voicePreviewPlay}
          title={preview.playing ? ui.chat.voicePreviewPause : ui.chat.voicePreviewPlay}
          className="size-8 shrink-0 rounded-full bg-info text-info-foreground hover:bg-info/90 hover:text-info-foreground md:size-7"
        >
          {preview.playing ? (
            <PauseGlyph className="size-3.5" />
          ) : (
            <Play className="ml-0.5 size-3.5 fill-current" strokeWidth={1.75} />
          )}
        </Button>
        <span className="min-w-0 flex-1">
          <VoiceWaveform
            peaks={draft.waveform}
            progress={progress}
            durationMs={draft.durationMs}
            onSeek={preview.seek}
            onTogglePlay={togglePreview}
            surface="draft"
            autoFit
            heightClass="h-6"
            disabled={uploading}
          />
        </span>
        <span className="shrink-0 font-mono text-[11px] whitespace-nowrap text-muted-foreground tabular-nums">
          {timeLabel}
        </span>
      </span>
      <VoiceSendButton
        uploading={uploading}
        action={voiceAction}
        onSend={() => {
          preview.pause();
          onSend();
        }}
      />
    </span>
  );
}
