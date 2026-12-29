import { useEffect } from 'react';
import { FastForward, Loader2, Mic, Play, Rewind, X } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { isDesktopShell } from '../../desktop/desktop-bridge.js';
import { PauseGlyph } from '../../ui/pause-glyph.js';
import { useChatHostNavigation } from '../chat-host.js';
import { useJumpStore } from '../jump-store.js';
import { formatVoiceDuration, formatVoiceSpeed } from './voice-format.js';
import { useVoicePlayerStore } from './voice-player-store.js';

/**
 * Невидимый сторож выхода из мессенджера (#1172, вердикт владельца 02.12):
 * при переключении между диалогами внутри мессенджера `MessengerBody` не
 * размонтируется и звук продолжает играть; при уходе в другой модуль портала
 * (Задачи / Проекты / Письма) воспроизведение мягко встаёт на паузу с
 * сохранением текущей секунды.
 */
export function VoiceMessengerExitGuard(): null {
  useEffect(() => {
    return () => {
      // В десктопе по В1 (#1992) голосовое продолжает играть в фоне при смене вкладки;
      // управление доступно через `GlobalVoiceMiniPlayer`. В браузере — прежняя пауза.
      if (isDesktopShell()) return;
      useVoicePlayerStore.getState().pause();
    };
  }, []);
  return null;
}

/**
 * Компактный мини-плеер активного голосового сообщения под шапкой диалога
 * в мессенджере (#1172, вердикт владельца 02.12 — канон Telegram):
 * не обрывается при прокрутке ленты, вводе текста или смене диалога внутри
 * мессенджера; показывает автора, интерактивный прогресс, время, скорость
 * 1×/1.5×/2×, переход к исходному сообщению и закрытие.
 */
export function VoiceMiniPlayer({
  className,
  onJumpOutside,
  jumpHandledOutside = false,
}: {
  className?: string;
  /** Резервная навигация к сообщению вне ChatHostProvider. */
  onJumpOutside?: (conversationId: string, messageId: string, threadRootId: string | null) => void;
  /** Если `true`, `onJumpOutside` сам ставит прыжок в нужную вкладку (без дубля в `useJumpStore`, #1992). */
  jumpHandledOutside?: boolean;
}) {
  const active = useVoicePlayerStore((s) => s.active);
  const queue = useVoicePlayerStore((s) => s.queue);
  const playing = useVoicePlayerStore((s) => s.playing);
  const loading = useVoicePlayerStore((s) => s.loading);
  const currentTimeMs = useVoicePlayerStore((s) => s.currentTimeMs);
  const durationMs = useVoicePlayerStore((s) => s.durationMs);
  const playbackRate = useVoicePlayerStore((s) => s.playbackRate);
  const host = useChatHostNavigation();

  if (!active) return null;

  const activeIndex = queue.findIndex((item) => item.attachmentId === active.attachmentId);
  const showQueueNav = queue.length > 1 && activeIndex >= 0;
  const hasPrev = activeIndex > 0;
  const hasNext = activeIndex >= 0 && activeIndex < queue.length - 1;
  const totalMs = Math.max(durationMs, active.durationMs);
  const progress = totalMs > 0 ? Math.min(1, currentTimeMs / totalMs) : 0;

  function handleToggle(): void {
    if (!active) return;
    useVoicePlayerStore.getState().toggle(active);
  }

  function handleJump(): void {
    if (!active) return;
    if (host) {
      host.openConversation(active.conversationId, active.threadRootId);
      useJumpStore.getState().request(active.conversationId, active.messageId, active.threadRootId);
    } else if (onJumpOutside) {
      onJumpOutside(active.conversationId, active.messageId, active.threadRootId);
      if (!jumpHandledOutside) {
        useJumpStore
          .getState()
          .request(active.conversationId, active.messageId, active.threadRootId);
      }
    } else {
      useJumpStore.getState().request(active.conversationId, active.messageId, active.threadRootId);
    }
  }

  function handleSeekBarClick(event: React.MouseEvent<HTMLDivElement>): void {
    if (!active || totalMs <= 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const fraction = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    useVoicePlayerStore.getState().seek(active.attachmentId, fraction * totalMs);
  }

  return (
    <div
      role="region"
      aria-label={ui.chat.voiceMiniPlayerLabel}
      className={cn(
        // Оверлей под баром беседы: не сдвигает ленту и фон чата при появлении и скрытии (#1519).
        'absolute inset-x-0 top-full z-10 flex h-10 items-center gap-1.5 border-b border-border bg-card px-2.5 md:gap-2 md:px-3 max-md:h-11',
        className,
      )}
    >
      <span className="flex shrink-0 items-center gap-0.5">
        {showQueueNav ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            data-compact-btn=""
            disabled={!hasPrev}
            onClick={() => useVoicePlayerStore.getState().playPrev()}
            aria-label={ui.chat.voiceMiniPlayerPrev}
            title={ui.chat.voiceMiniPlayerPrev}
            className="size-7 shrink-0 text-info hover:text-info disabled:text-muted-foreground disabled:opacity-35 md:size-6"
          >
            <Rewind className="size-3.5 fill-current" strokeWidth={1.5} />
          </Button>
        ) : null}

        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          data-compact-btn=""
          onClick={handleToggle}
          aria-label={playing ? ui.chat.voicePause : ui.chat.voicePlay}
          title={playing ? ui.chat.voicePause : ui.chat.voicePlay}
          className="size-8 shrink-0 text-info hover:text-info md:size-6"
        >
          {loading ? (
            <Loader2 className="size-3.5 animate-spin" strokeWidth={2} />
          ) : playing ? (
            <PauseGlyph className="size-3.5" />
          ) : (
            <Play className="ml-0.5 size-3.5 fill-current" strokeWidth={1.75} />
          )}
        </Button>

        {showQueueNav ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            data-compact-btn=""
            disabled={!hasNext}
            onClick={() => useVoicePlayerStore.getState().playNext()}
            aria-label={ui.chat.voiceMiniPlayerNext}
            title={ui.chat.voiceMiniPlayerNext}
            className="size-7 shrink-0 text-info hover:text-info disabled:text-muted-foreground disabled:opacity-35 md:size-6"
          >
            <FastForward className="size-3.5 fill-current" strokeWidth={1.5} />
          </Button>
        ) : null}
      </span>

      <button
        type="button"
        data-compact-btn=""
        onClick={handleJump}
        title={ui.chat.voiceMiniPlayerJump}
        className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1 py-0.5 text-left transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        <Mic className="size-3 shrink-0 text-info" strokeWidth={1.75} />
        <span className="truncate text-xs font-semibold text-foreground">{active.authorName}</span>
        <span className="hidden truncate text-xs text-muted-foreground sm:inline">
          {ui.chat.voice}
        </span>
      </button>

      <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
        {formatVoiceDuration(currentTimeMs)} / {formatVoiceDuration(totalMs)}
      </span>

      <button
        type="button"
        data-compact-btn=""
        onClick={() => useVoicePlayerStore.getState().cycleSpeed()}
        aria-label={`${ui.chat.voiceSpeed} ${formatVoiceSpeed(playbackRate)}`}
        title={ui.chat.voiceSpeed}
        className="inline-flex h-6 shrink-0 items-center justify-center rounded-md bg-muted px-1.5 pt-px font-mono text-[11px] leading-none font-medium text-foreground/80 tabular-nums transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring md:h-5"
      >
        {formatVoiceSpeed(playbackRate)}
      </button>

      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        data-compact-btn=""
        onClick={() => useVoicePlayerStore.getState().stop()}
        aria-label={ui.chat.voiceMiniPlayerClose}
        title={ui.chat.voiceMiniPlayerClose}
        className="size-8 shrink-0 text-muted-foreground md:size-6"
      >
        <X className="size-3.5" strokeWidth={1.75} />
      </Button>

      {/* Кликабельная полоска прогресса по нижней кромке мини-плеера (канон Telegram). */}
      <div
        role="presentation"
        onClick={handleSeekBarClick}
        className="absolute inset-x-0 bottom-0 h-1 cursor-pointer bg-transparent"
      >
        <div
          className="h-full bg-info transition-[width] duration-75"
          style={{ width: `${progress * 100}%` }}
        />
      </div>
    </div>
  );
}
