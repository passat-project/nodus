import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { fallbackWaveform, formatVoiceDuration, resampleWaveform } from './voice-format.js';

/** Шаг одного штриха звуковой волны (2px палочка + 1.5px зазор, канон Telegram). */
const BAR_PITCH_PX = 3.5;
const MIN_AUTO_BARS = 36;
const MAX_AUTO_BARS = 220;

/**
 * Интерактивная звуковая волна-скруббер голосового сообщения (#1172):
 * - в пузыре ленты (`autoFit=false`, по умолчанию): фиксированные 60 плотных
 *   штрихов по 2px с зазором 1.5px (~208px) без ResizeObserver — не дёргается
 *   при отправке новых сообщений и перерисовке ленты;
 * - в широком черновике композера (`autoFit=true`): адаптивная плотность по
 *   фактической ширине через `useLayoutEffect` + `ResizeObserver`;
 * - клик, перетаскивание (pointer capture) и клавиатура (←/→ ±5 с, Home/End, Space).
 */

export function VoiceWaveform({
  peaks,
  progress,
  durationMs,
  onSeek,
  onTogglePlay,
  surface = 'incoming',
  barsCount = 60,
  autoFit = false,
  heightClass = 'h-7',
  disabled = false,
}: {
  peaks: readonly number[] | null | undefined;
  /** Доля воспроизведения 0..1. */
  progress: number;
  durationMs: number;
  onSeek: (fraction: number) => void;
  onTogglePlay?: () => void;
  /** Поверхность рендера: свой залитый пузырь, чужой пузырь или черновик в композере. */
  surface?: 'outgoing' | 'incoming' | 'draft';
  barsCount?: number;
  /** Подстраивать число штрихов под ширину контейнера (для широкого черновика). */
  autoFit?: boolean;
  heightClass?: string;
  disabled?: boolean;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [draggingFraction, setDraggingFraction] = useState<number | null>(null);
  const [measuredBars, setMeasuredBars] = useState<number | null>(null);

  useLayoutEffect(() => {
    if (!autoFit) return;
    const el = trackRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = (width: number): void => {
      if (width <= 0) return;
      const count = Math.max(
        MIN_AUTO_BARS,
        Math.min(MAX_AUTO_BARS, Math.floor((width + 1.5) / BAR_PITCH_PX)),
      );
      setMeasuredBars((prev) => (prev === count ? prev : count));
    };
    update(el.clientWidth);
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? el.clientWidth;
      update(width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [autoFit]);

  const effectiveBars = autoFit && measuredBars !== null ? measuredBars : barsCount;

  const bars = useMemo(() => {
    if (peaks && peaks.length > 0) return resampleWaveform(peaks, effectiveBars);
    return fallbackWaveform(effectiveBars);
  }, [peaks, effectiveBars]);

  const effectiveProgress = Math.max(0, Math.min(1, draggingFraction ?? progress));

  function fractionFromClientX(clientX: number): number {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  }

  function handlePointerDown(event: React.PointerEvent<HTMLDivElement>): void {
    if (disabled) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    const next = fractionFromClientX(event.clientX);
    setDraggingFraction(next);
    onSeek(next);
  }

  function handlePointerMove(event: React.PointerEvent<HTMLDivElement>): void {
    if (draggingFraction === null || disabled) return;
    const next = fractionFromClientX(event.clientX);
    setDraggingFraction(next);
    onSeek(next);
  }

  function handlePointerUp(event: React.PointerEvent<HTMLDivElement>): void {
    if (draggingFraction === null) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setDraggingFraction(null);
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (disabled) return;
    const step = durationMs > 0 ? Math.min(1, 5_000 / durationMs) : 0.1;
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      onSeek(Math.min(1, effectiveProgress + step));
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      onSeek(Math.max(0, effectiveProgress - step));
    } else if (event.key === 'Home') {
      event.preventDefault();
      onSeek(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      onSeek(1);
    } else if (event.key === ' ' && onTogglePlay) {
      event.preventDefault();
      onTogglePlay();
    }
  }

  const playedColor = surface === 'outgoing' ? 'bg-bubble-out-accent' : 'bg-info';
  const unplayedColor =
    surface === 'outgoing'
      ? 'bg-bubble-out-accent/30'
      : surface === 'draft'
        ? 'bg-muted-foreground/30'
        : 'bg-foreground/20';

  const currentMs = Math.round(effectiveProgress * Math.max(durationMs, 0));
  const valueText = `${formatVoiceDuration(currentMs)} / ${formatVoiceDuration(durationMs)}`;

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={ui.chat.voiceScrubber}
      aria-valuemin={0}
      aria-valuemax={Math.max(1, Math.round(durationMs / 1000))}
      aria-valuenow={Math.round(currentMs / 1000)}
      aria-valuetext={valueText}
      aria-disabled={disabled || undefined}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onKeyDown={handleKeyDown}
      className={cn(
        'relative flex w-full min-w-0 select-none items-center gap-[1.5px] rounded-md py-1 outline-none',
        'focus-visible:ring-1 focus-visible:ring-ring',
        disabled ? 'cursor-default opacity-60' : 'cursor-pointer',
        heightClass,
      )}
    >
      {bars.map((peak, index) => {
        const ratio = (index + 0.5) / bars.length;
        const active = ratio <= effectiveProgress && effectiveProgress > 0;
        // Минимальная высота 14% сохраняет аккуратную линию на тихих паузах речи.
        const pct = Math.max(14, Math.min(100, peak));
        return (
          <span
            key={index}
            aria-hidden
            className={cn(
              autoFit
                ? 'min-w-[1.5px] max-w-[2.5px] flex-1 rounded-full transition-colors duration-75'
                : 'w-[2px] shrink-0 rounded-full transition-colors duration-75',
              active ? playedColor : unplayedColor,
            )}
            style={{ height: `${pct}%` }}
          />
        );
      })}
    </div>
  );
}
