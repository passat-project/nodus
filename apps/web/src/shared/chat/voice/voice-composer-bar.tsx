import { useEffect, useRef, useState } from 'react';
import { Loader2, Mic, Pause, Play, Trash2 } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { SendHexIcon } from '../../ui/send-hex-icon.js';
import { formatVoiceDuration } from './voice-format.js';
import { VoiceHoldHints } from './voice-hold-hints.js';
import { useVoicePlayerStore } from './voice-player-store.js';
import type { VoiceRecordingDraft } from './voice-recorder-engine.js';
import { VoiceWaveform } from './voice-waveform.js';

/**
 * UI записи голосового в островке композера (#1172):
 * 1) `VoiceRecordingRow` — заменяет строку ввода во время живой записи
 *    (пульсирующий индикатор, таймер, живая волна, Удалить / Пауза / Отправить);
 * 2) `VoiceDraftBanner` — надстройка НАД областью ввода для черновика на паузе
 *    (отделена от цитаты ответа: мягкая карточка с предпрослушиванием, волной,
 *    дозаписью и удалением; позволяет спокойно дописать подпись и отправить).
 */

export function VoiceRecordingRow({
  durationMs,
  liveLevels,
  uploading = false,
  hold = null,
  onPause,
  onDiscard,
  onSend,
}: {
  durationMs: number;
  liveLevels: readonly number[];
  uploading?: boolean;
  /** Жест удержания (#1301): прячем кнопки, показываем подсказки свайпов. */
  hold?: { cancelArmed: boolean; lockArmed: boolean } | null;
  onPause: () => void;
  onDiscard: () => void;
  onSend: () => void;
}) {
  const bars = liveLevels.length > 0 ? liveLevels : [12, 16, 12];
  const holdMode = hold !== null;
  const timer = (
    <span className="flex shrink-0 items-center gap-1.5">
      <span aria-hidden className="size-2 shrink-0 animate-pulse rounded-full bg-destructive" />
      <span className="min-w-[3.2rem] font-mono text-xs font-medium text-foreground tabular-nums">
        {formatVoiceDuration(durationMs)}
      </span>
    </span>
  );
  const wave = (
    /* Живая скользящая волна громкости микрофона (плотные штрихи без transition-[height],
       чтобы при сдвиге окна палочки не дребезжали по высоте, #1172). */
    <span
      aria-hidden
      className="flex h-7 min-w-0 flex-1 items-center justify-end gap-[1.5px] overflow-hidden px-1"
    >
      {bars.map((level, index) => (
        <span
          key={index}
          className="w-[2px] shrink-0 rounded-full bg-info/80"
          style={{ height: `${Math.max(14, Math.min(100, level))}%` }}
        />
      ))}
    </span>
  );
  const row = (
    <span className="flex min-h-9 w-full items-center gap-1.5 px-1">
      {holdMode ? null : (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={onDiscard}
          disabled={uploading}
          aria-label={ui.chat.voiceRecordDelete}
          title={ui.chat.voiceRecordDelete}
          className="shrink-0 text-muted-foreground hover:text-destructive"
        >
          <Trash2 className="size-4" strokeWidth={1.75} />
        </Button>
      )}

      {timer}
      {wave}

      {holdMode ? null : (
        <>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onPause}
            disabled={uploading}
            aria-label={ui.chat.voiceRecordPause}
            title={ui.chat.voiceRecordPause}
            className="shrink-0 text-muted-foreground hover:text-foreground"
          >
            <Pause className="size-4" strokeWidth={1.75} />
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onSend}
            disabled={uploading}
            aria-label={ui.chat.voiceRecordSend}
            title={ui.chat.voiceRecordSend}
            className="shrink-0 text-info hover:text-info"
          >
            {uploading ? (
              <Loader2 className="size-4 animate-spin" strokeWidth={2} />
            ) : (
              <SendHexIcon className="size-5" />
            )}
          </Button>
        </>
      )}
    </span>
  );

  if (!holdMode) return row;
  return (
    <span className="flex w-full flex-col gap-1">
      <VoiceHoldHints cancelArmed={hold.cancelArmed} lockArmed={hold.lockArmed} />
      {row}
    </span>
  );
}

/**
 * Надстройка черновика голосового на паузе (#1172):
 * живёт в островке композера ПОД цитатой ответа (если она есть) и НАД полем
 * текста. Визуально оформлена как свой компактный артефакт-вложение
 * (`border border-border/60 bg-muted/50`), чтобы мгновенно отличаться от
 * чужой цитаты с цветной полоской слева.
 */
export function VoiceDraftBanner({
  draft,
  uploading = false,
  onResume,
  onDiscard,
}: {
  draft: VoiceRecordingDraft;
  uploading?: boolean;
  onResume: () => void;
  onDiscard: () => void;
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentMs, setCurrentMs] = useState(0);

  useEffect(() => {
    const audio = new Audio(draft.objectUrl);
    audioRef.current = audio;
    const onTime = () => setCurrentMs(Math.round(audio.currentTime * 1000));
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onEnded = () => {
      setPlaying(false);
      setCurrentMs(0);
    };
    audio.addEventListener('timeupdate', onTime);
    audio.addEventListener('playing', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('ended', onEnded);
    return () => {
      audio.pause();
      audio.removeEventListener('timeupdate', onTime);
      audio.removeEventListener('playing', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('ended', onEnded);
      audioRef.current = null;
      setPlaying(false);
      setCurrentMs(0);
    };
  }, [draft.objectUrl]);

  function togglePreview(): void {
    const audio = audioRef.current;
    if (!audio) return;
    if (playing) {
      audio.pause();
      return;
    }
    // Пауза глобального плеера, чтобы предпрослушивание не накладывалось на чужое аудио.
    useVoicePlayerStore.getState().pause();
    void audio.play().catch(() => setPlaying(false));
  }

  function seekPreview(fraction: number): void {
    const audio = audioRef.current;
    const targetMs = Math.round(fraction * draft.durationMs);
    setCurrentMs(targetMs);
    if (audio && Number.isFinite(targetMs / 1000)) {
      try {
        audio.currentTime = targetMs / 1000;
      } catch {
        // Аудио ещё не загрузило метаданные.
      }
    }
  }

  const progress = draft.durationMs > 0 ? Math.min(1, currentMs / draft.durationMs) : 0;

  return (
    <span
      role="group"
      aria-label={ui.chat.voice}
      className={cn(
        'flex min-w-0 items-center gap-2 rounded-[10px] border border-border/60 bg-muted/50 px-2 py-1.5',
        uploading && 'opacity-70',
      )}
    >
      <button
        type="button"
        onClick={togglePreview}
        disabled={uploading}
        aria-label={playing ? ui.chat.voicePreviewPause : ui.chat.voicePreviewPlay}
        title={playing ? ui.chat.voicePreviewPause : ui.chat.voicePreviewPlay}
        className={cn(
          'flex size-7 shrink-0 items-center justify-center rounded-full bg-info text-primary-foreground',
          'transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
        )}
      >
        {playing ? (
          <Pause className="size-3.5 fill-current" strokeWidth={1.75} />
        ) : (
          <Play className="ml-0.5 size-3.5 fill-current" strokeWidth={1.75} />
        )}
      </button>

      <span className="min-w-0 flex-1">
        <VoiceWaveform
          peaks={draft.waveform}
          progress={progress}
          durationMs={draft.durationMs}
          onSeek={seekPreview}
          onTogglePlay={togglePreview}
          surface="draft"
          autoFit
          heightClass="h-6"
          disabled={uploading}
        />
      </span>

      <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
        {playing || currentMs > 0
          ? `${formatVoiceDuration(currentMs)} / ${formatVoiceDuration(draft.durationMs)}`
          : formatVoiceDuration(draft.durationMs)}
      </span>

      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        onClick={() => {
          audioRef.current?.pause();
          onResume();
        }}
        disabled={uploading}
        aria-label={ui.chat.voiceRecordResume}
        title={ui.chat.voiceRecordResume}
        className="shrink-0 text-muted-foreground hover:text-info"
      >
        <Mic className="size-3.5" strokeWidth={1.75} />
      </Button>

      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        onClick={() => {
          audioRef.current?.pause();
          onDiscard();
        }}
        disabled={uploading}
        aria-label={ui.chat.voiceRecordDelete}
        title={ui.chat.voiceRecordDelete}
        className="shrink-0 text-muted-foreground hover:text-destructive"
      >
        <Trash2 className="size-3.5" strokeWidth={1.75} />
      </Button>
    </span>
  );
}
